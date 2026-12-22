// Pagewright: look up web links in Google's Web Risk lists (malware, phishing, unwanted software).
// Deploy with "Verify JWT" OFF: readers who are not signed in open links too. Secrets it needs:
//   WEB_RISK_KEY         an API key from Google Cloud, restricted to the Web Risk API
//   PW_FUNCTIONS_SECRET  already set for the payment functions
//   PW_SITE_URLS         optional, comma separated site addresses, default below
// The database (0023_link_safety.sql) keeps the answers, limits the number of lookups a day, and for
// visitors only answers about links they can see. Only the link itself is sent to Google.
const env = (name: string) => (Deno.env.get(name) || '').trim().replace(/^["']+|["']+$/g, '');
const SITES = (Deno.env.get('PW_SITE_URLS') || 'https://corey-rp.github.io/pagewright/,http://localhost:5188/')
  .split(',').map((s) => s.trim()).filter(Boolean);
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SECRET = env('PW_FUNCTIONS_SECRET');
const KEY = env('WEB_RISK_KEY');
const LISTS = ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE'];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function cors(req: Request) {
  const origin = req.headers.get('origin') || '';
  const ok = SITES.some((s) => new URL(s).origin === origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : new URL(SITES[0]).origin,
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-pw-pub, x-pw-key',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json' } });

async function rpc(req: Request, name: string, args: Record<string, unknown>) {
  // The key of a password book travels along, so the database can tell who may see its links.
  const pass: Record<string, string> = {};
  for (const h of ['x-pw-pub', 'x-pw-key']) { const v = req.headers.get(h); if (v) pass[h] = v; }
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { ...pass, apikey: ANON, ...(ANON.startsWith('eyJ') ? { Authorization: `Bearer ${ANON}` } : {}), 'Content-Type': 'application/json', 'Content-Profile': 'pagewright', 'Accept-Profile': 'pagewright' },
    body: JSON.stringify({ secret: SECRET, ...args }),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`Database call ${name} failed (${r.status})`);
  return text ? JSON.parse(text) : null;
}

/** The signed-in user's id, as confirmed by Supabase Auth, or null for a visitor. */
async function userId(req: Request) {
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer eyJ')) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON, Authorization: auth } });
  return r.ok ? ((await r.json())?.id as string) || null : null;
}

/** Asks Google about one link. Null when there is no answer, which is never read as "safe". */
async function ask(url: string) {
  const q = new URLSearchParams({ uri: url });
  LISTS.forEach((t) => q.append('threatTypes', t));
  try {
    const r = await fetch(`https://webrisk.googleapis.com/v1/uris:search?${q}`, { headers: { 'X-Goog-Api-Key': KEY }, signal: AbortSignal.timeout(4000) });
    if (!r.ok) { console.error('Web Risk answered', r.status); await r.body?.cancel(); return null; }
    const threat = (await r.json())?.threat;
    const types: string[] = threat?.threatTypes || [];
    return { url, bad: types.length > 0, threats: types, expires: threat?.expireTime || null };
  } catch (err) {
    console.error('Web Risk could not be reached', (err as Error).name);
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
  if (req.method !== 'POST') return json(req, { error: 'Use POST.' }, 405);
  if (!SECRET) return json(req, { error: 'Link checks are not set up yet.' }, 503);
  try {
    const body = await req.json().catch(() => ({}));
    const urls = [...new Set(Array.isArray(body.urls) ? body.urls : [])]
      .filter((u): u is string => typeof u === 'string' && [...u].length <= 500 && // counted in characters, as the database does
         /^https?:\/\//i.test(u));
    if (!urls.length || urls.length > 50) return json(req, { error: 'Send 1 to 50 web links.' }, 400);
    const items = urls.flatMap((url) => { try { return [{ url, host: new URL(url).hostname }]; } catch { return []; } });
    const id = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : null);
    const found: { url: string; state: string }[] = await rpc(req, 'link_lookup', {
      uid: await userId(req), items, pub_id: id(body.pub), owner_id: id(body.owner),
    });
    const todo = KEY ? found.filter((f) => f.state === 'check') : [];
    const got: NonNullable<Awaited<ReturnType<typeof ask>>>[] = [];
    for (let i = 0; i < todo.length; i += 10) {
      const part = await Promise.all(todo.slice(i, i + 10).map((f) => ask(f.url)));
      got.push(...part.filter((x) => x !== null));
      if (part.every((x) => x === null)) break; // Google is not answering: do not wait for the rest
    }
    if (got.length) await rpc(req, 'link_save', { items: got }).catch((e) => console.error(e));
    const fresh = new Map(got.map((g) => [g.url, g.bad ? 'bad' : 'ok']));
    return json(req, { links: found.map((f) => ({ url: f.url, state: f.state === 'check' ? fresh.get(f.url) || 'unknown' : f.state })) });
  } catch (err) {
    console.error(err);
    return json(req, { error: 'The links could not be checked. Try again.' }, 500);
  }
});
