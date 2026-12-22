// Reading sessions for publisher statistics (0008_stats.sql). One session per open reader:
// the pages shown, the time spent, and whether it was an embed. Nothing personal is sent.
// Sessions are sent every 20 seconds while something changed, and when the reader closes
// or the tab is hidden. Private books and the publisher's own visits are ignored by the
// database; the reader also skips them to save requests.
import { cloud } from './data.js';

const FLUSH_MS = 20000;

export class ReadTracker {
  constructor(pub, { embed = false, isOwner = false } = {}) {
    this.enabled = pub.source === 'cloud' && pub.visibility !== 'private' && !isOwner;
    this.pubId = pub.id;
    this.embed = embed;
    this.sid = crypto.randomUUID();
    this.pages = new Set();
    this.clicks = new Set();
    this.sent = 0;
    this.visibleMs = 0;
    this.visibleSince = document.visibilityState === 'visible' ? performance.now() : null;
    if (!this.enabled) return;
    this.timer = setInterval(() => this.flush(), FLUSH_MS);
    this.onVis = () => {
      if (document.visibilityState === 'hidden') { this.pause(); this.flush(true); } else this.visibleSince = performance.now();
    };
    this.onHide = () => { this.pause(); this.flush(true); };
    document.addEventListener('visibilitychange', this.onVis);
    window.addEventListener('pagehide', this.onHide);
  }

  pause() {
    if (this.visibleSince !== null) { this.visibleMs += performance.now() - this.visibleSince; this.visibleSince = null; }
  }

  seconds() {
    const live = this.visibleSince !== null ? performance.now() - this.visibleSince : 0;
    return Math.round((this.visibleMs + live) / 1000);
  }

  /** Pages are 1-based. */
  seen(...pages) {
    if (!this.enabled) return;
    pages.forEach((p) => Number.isInteger(p) && p > 0 && this.pages.size < 300 && this.pages.add(p));
  }

  /** A web or email link opened on a page (1-based). Each link counts once per visit (0021_link_clicks.sql). */
  clicked(page, url) {
    if (!this.enabled || !url || this.clicks.has(`${page} ${url}`)) return;
    this.clicks.add(`${page} ${url}`);
    this.seen(page);
    const body = { sid: this.sid, pub_id: this.pubId, read_pages: [...this.pages], on_page: page, link_url: url, secs: this.seconds(), is_embed: this.embed };
    cloud().then((c) => c?.recordClick(body)).catch(() => {});
  }

  flush(leaving = false) {
    if (!this.enabled || !this.pages.size) return;
    const secs = this.seconds();
    // Nothing new since the last send (time alone is sent only when leaving).
    if (this.pages.size === this.sent && !leaving) return;
    if (leaving && this.pages.size === this.sent && secs - (this.sentSecs || 0) < 5) return;
    this.sent = this.pages.size;
    this.sentSecs = secs;
    const body = { sid: this.sid, pub_id: this.pubId, read_pages: [...this.pages], secs, is_embed: this.embed };
    cloud().then((c) => c?.recordReading(body)).catch(() => {});
  }

  destroy() {
    if (!this.enabled) return;
    this.pause();
    this.flush(true);
    clearInterval(this.timer);
    document.removeEventListener('visibilitychange', this.onVis);
    window.removeEventListener('pagehide', this.onHide);
    this.enabled = false;
  }
}
