// Shared bits for books for sale: price labels and the Buy button.
import { cloud, getUser } from './data.js';
import { toast, siteBase } from './ui.js';
import { trackEvent } from './analytics.js';

const SYMBOLS = { usd: '$', cad: 'CA$', aud: 'A$', eur: '€', gbp: '£' };
export const CURRENCIES = [['usd', 'US dollars'], ['eur', 'Euros'], ['gbp', 'Pounds'], ['cad', 'Canadian dollars'], ['aud', 'Australian dollars']];

/** 1299, 'usd' -> "$12.99" */
export function formatPrice(cents, currency = 'usd') {
  const n = (Number(cents) || 0) / 100;
  return `${SYMBOLS[currency] || ''}${n % 1 ? n.toFixed(2) : n.toFixed(0)}${SYMBOLS[currency] ? '' : ` ${String(currency).toUpperCase()}`}`;
}

/**
 * Starts buying a publication. Signed-out readers go to sign in first and come back here.
 * Inside an embed, the publication opens on the site, because Stripe cannot run in a frame.
 */
export async function buyPublication(pub, btn = null, { embed = false } = {}) {
  if (embed || window.self !== window.top) {
    window.open(`${siteBase()}#/doc/${pub.id}`, '_blank', 'noopener');
    return;
  }
  const user = await getUser().catch(() => null);
  if (!user) {
    try { sessionStorage.setItem('pw:return', `#/doc/${pub.id}`); } catch { /* storage blocked */ }
    toast('Sign in or create a free account to buy');
    location.hash = '#/signin';
    return;
  }
  if (btn) { btn.disabled = true; btn.dataset.label = btn.textContent; btn.textContent = 'Opening checkout...'; }
  trackEvent('buy-click', { book: pub.id });
  try {
    const out = await (await cloud()).startCheckout(pub.id);
    if (out.already) { toast('You already own this. Opening it now.'); location.hash = `#/read/${pub.id}`; }
  } catch (err) {
    toast(err.message || 'Could not open checkout.');
    if (btn) { btn.disabled = false; btn.textContent = btn.dataset.label; }
  }
}
