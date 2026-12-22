// Uploads that survive a dropped connection. A small file is simply sent again; a large one goes up in
// pieces and carries on from the last piece. The pieces follow the tus protocol (https://tus.io), which
// Supabase Storage speaks at /storage/v1/upload/resumable. js/cloud.js decides which file goes which way.

export const PIECE = 6 * 1024 * 1024; // Supabase accepts pieces of exactly this size (the last one may be smaller)
const WAITS = [1, 3, 5, 10, 20, 30, 30, 30, 30, 30].map((s) => s * 1000); // about three minutes in all, while online
const SILENCE = 90000; // no progress for this long counts as a dropped connection

/** `status` is the HTTP status, or 0 when there was no answer. `body` is what the server said. */
export class UploadError extends Error {
  constructor(status, body = '') { super(`Upload failed (${status || 'no connection'})`); this.status = status; this.body = body; }
}
/** The reason a stopped upload rejects with. */
export const stopped = () => new DOMException('The upload was stopped.', 'AbortError');

/** One request with upload progress. Resolves with the finished XHR; rejects with UploadError or an AbortError. */
function sendRequest(method, url, headers, body, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(stopped()); return; }
    const xhr = new XMLHttpRequest();
    let quiet;
    const abort = () => xhr.abort();
    const listen = () => { clearTimeout(quiet); quiet = setTimeout(abort, SILENCE); };
    xhr.open(method, url);
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = (e) => { listen(); if (e.lengthComputable) onProgress?.(e.loaded); };
    xhr.onloadend = () => {
      clearTimeout(quiet);
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) reject(stopped());
      else if (xhr.status >= 200 && xhr.status < 300) resolve(xhr);
      else reject(new UploadError(xhr.status, xhr.responseText));
    };
    signal?.addEventListener('abort', abort);
    listen();
    xhr.send(body ?? null);
  });
}

/** Waits `ms`, or while the browser is offline, until it is back. */
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    let timer;
    const done = (fn, v) => { clearTimeout(timer); window.removeEventListener('online', back); signal?.removeEventListener('abort', stop); fn(v); };
    const back = () => done(resolve);
    const stop = () => done(reject, stopped());
    if (signal?.aborted) { reject(stopped()); return; }
    window.addEventListener('online', back);
    signal?.addEventListener('abort', stop);
    if (navigator.onLine !== false) timer = setTimeout(back, ms);
  });
}

const base64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const mayPass = (status) => [0, 401, 408, 409, 423, 425, 429].includes(status) || status >= 500;
const taken = (e) => e.status === 409 || /already exists|duplicate/i.test(e.body);

/**
 * Runs `step(tries, fine)` until it is through. When the connection is lost it waits and runs it again;
 * the step calls fine() once it is moving again. onWait(true) when it starts to wait, onWait(false) after.
 */
async function carryOn(step, { onWait, signal }) {
  let tries = 0;
  const fine = () => { if (tries) { tries = 0; onWait?.(false); } };
  for (;;) {
    try { await step(tries, fine); fine(); return; } catch (e) {
      if (!(e instanceof UploadError) || !mayPass(e.status)) throw e;
      if (tries >= WAITS.length && navigator.onLine !== false) throw e;
      onWait?.(true);
      await pause(WAITS[Math.min(tries, WAITS.length - 1)], signal);
      tries++;
    }
  }
}

/** Uploads a small file in one request to `url`, which nobody else writes to. `headers()` gives the sign-in headers. */
export const uploadWhole = ({ url, headers, blob, type, cacheSeconds, onProgress, onWait, signal }) => carryOn(async (tries) => {
  try {
    await sendRequest('POST', url, { ...(await headers()), 'x-upsert': 'false', 'cache-control': `max-age=${cacheSeconds}`, 'Content-Type': type }, blob, { onProgress, signal });
  } catch (e) {
    if (!(tries && taken(e))) throw e; // it had arrived the first time; only the answer was lost
  }
}, { onWait, signal });

/**
 * Uploads `blob` in pieces to `path` in `bucket`. The path must be new and used by nobody else.
 *   endpoints: resumable upload addresses, best first; headers(): the sign-in headers, asked for before every request
 *   onProgress(bytes); onWait(true) when the connection is lost, onWait(false) when it carries on
 */
export async function uploadInPieces({ endpoints, headers, bucket, path, blob, type, cacheSeconds, onProgress, onWait, signal }) {
  const size = blob.size;
  const about = Object.entries({ bucketName: bucket, objectName: path, contentType: type, cacheControl: String(cacheSeconds) })
    .map(([k, v]) => `${k} ${base64(v)}`).join(',');
  const send = async (method, url, extra, body, onLoaded) => sendRequest(method, url, { ...(await headers()), 'Tus-Resumable': '1.0.0', ...extra }, body, { onProgress: onLoaded, signal });
  let url = '';
  let sentLast = false; // the last piece went out, so the file may be complete even without an answer
  let restarts = 0;
  // From the beginning, twice at most: a server that never finishes a file must not get it over and over.
  const restart = () => { url = ''; return new UploadError(++restarts > 2 ? 422 : 503, 'The server could not finish the file. Try again later.'); };
  const start = async (tries) => {
    const endpoint = endpoints[tries % endpoints.length];
    const made = await send('POST', endpoint, { 'Upload-Length': String(size), 'Upload-Metadata': about, 'x-upsert': 'false' });
    const where = made.getResponseHeader('Location');
    if (!where) throw new UploadError(502, 'No upload address.');
    url = new URL(where, endpoint).href;
  };
  try {
    await carryOn(async (tries, fine) => {
      let at = 0;
      try {
        if (url) {
          const now = await send('HEAD', url, {});
          at = Number(now.getResponseHeader('Upload-Offset')) || 0;
          // Every piece is there, but the server never turned them into a file: start again.
          if (at >= size && !now.getResponseHeader('Supabase-Object-Id')) throw restart();
        } else await start(tries);
        while (at < size) {
          const from = at;
          const end = Math.min(from + PIECE, size);
          if (end === size) sentLast = true;
          const got = await send('PATCH', url, { 'Upload-Offset': String(from), 'Content-Type': 'application/offset+octet-stream' }, blob.slice(from, end), (n) => onProgress?.(Math.min(from + n, end)));
          at = Number(got.getResponseHeader('Upload-Offset')) || end;
          fine();
          onProgress?.(at);
        }
      } catch (e) {
        if (!url && sentLast && taken(e)) return; // it was complete; only the answer was lost
        if (url && [404, 410].includes(e.status)) throw restart(); // forgotten by the server
        throw e;
      }
    }, { onWait, signal });
  } catch (e) {
    // Tell the server to drop the pieces it has. It does so by itself after a day if this does not arrive.
    if (url) headers().then((h) => fetch(url, { method: 'DELETE', headers: { ...h, 'Tus-Resumable': '1.0.0' }, keepalive: true })).catch(() => {});
    throw e;
  }
}
