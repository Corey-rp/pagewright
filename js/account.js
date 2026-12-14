// Settings sections for your data: export it as JSON, or delete your Pagewright account.
// The work itself is in cloud.js (exportMyDataFile, getDeletionCheck, deleteMyAccount).
// Your sign-in is shared with other reupd services, so deleting never touches it.
import { esc, icon, setTitle, toast, $ } from './ui.js';

const SUPPORT = 'reupd.business@gmail.com';
const STRIPE_CLOSE = 'https://support.stripe.com/questions/close-a-stripe-account';

const DELETES = [
  'Your profile: display name, username, bio and social links.',
  'Every publication you made, with its pages, covers, videos and files.',
  'Comments you wrote on anyone\'s publications, and all comments on yours.',
  'Your collections, page links, reading statistics and branding (including your logo).',
  'Your access to books you bought. They stop opening for you. The seller keeps an anonymous record of the sale.',
  'Your Pagewright plan and seller records.',
];

/** The Export and Delete sections, appended under the settings form. `c` is the cloud module. */
export function accountSections(main, c, prof) {
  const host = document.createElement('div');
  host.className = 'account-zone';
  host.innerHTML = `
    <section class="zone" aria-labelledby="export-h">
      <h2 id="export-h">Export your data</h2>
      <p>Download a copy of what Pagewright holds about you as one JSON file: your profile, publications with their page lists and file links, comments, collections, purchases, sales and plan status.</p>
      <p class="hint">Links to private publications expire after about six hours, so download the files you want to keep soon after exporting.</p>
      <p class="form-error" role="alert" hidden data-export-error></p>
      <div class="gate__actions"><button class="btn" type="button" data-export>${icon('download')}Export my data</button></div>
    </section>
    <section class="zone zone--danger" aria-labelledby="delete-h">
      <h2 id="delete-h">Delete your Pagewright account</h2>
      <p>This permanently deletes your Pagewright data. It cannot be undone, so export it first if you want a copy.</p>
      <h3>What will be deleted</h3>
      <ul class="zone__list">${DELETES.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      <h3>What stays</h3>
      <ul class="zone__list">
        <li>Your sign-in is shared with other reupd services and stays. Deleting here only removes Pagewright data.</li>
        <li>Payment records held by Stripe, and sales records Pagewright must keep for tax and accounting.</li>
      </ul>
      <div class="zone__checks" data-checks aria-live="polite"><p class="meta">Checking whether your account can be deleted...</p></div>
      <div class="gate__actions"><button class="btn btn--danger" type="button" data-delete disabled>${icon('trash')}Delete my account</button></div>
    </section>`;
  main.querySelector('.wrap').append(host);

  const expBtn = $('[data-export]', host);
  const expErr = $('[data-export-error]', host);
  expBtn.addEventListener('click', async () => {
    expErr.hidden = true;
    expBtn.disabled = true;
    const label = expBtn.innerHTML;
    expBtn.textContent = 'Preparing your file...';
    try {
      const name = await c.exportMyDataFile();
      toast(`Saved ${name}`);
    } catch (ex) {
      console.error(ex);
      expErr.textContent = `Could not export your data. ${ex?.message || ''}`.trim();
      expErr.hidden = false;
    } finally {
      expBtn.innerHTML = label;
      expBtn.disabled = false;
    }
  });

  const delBtn = $('[data-delete]', host);
  const checks = $('[data-checks]', host);
  c.getDeletionCheck().then((chk) => {
    renderChecks(checks, delBtn, chk);
    delBtn.addEventListener('click', () => openDeleteDialog(c, prof, chk, host));
  }).catch((ex) => {
    console.error(ex);
    checks.innerHTML = `<p class="notice-box notice-box--block" role="alert">Could not check your account. ${esc(ex?.message || 'Try reloading the page.')}</p>`;
  });
  return host;
}

/** Fills the blocker and info messages, and enables the delete button when nothing blocks it. */
export function renderChecks(box, btn, chk) {
  const out = [];
  let blocked = false;
  if (!chk.ready) {
    blocked = true;
    out.push(['block', '<strong>Account deletion is not switched on yet.</strong> The 0016 database update has not been run on this site. See SETUP-SUPABASE.md, Account deletion (0016).']);
  }
  if (chk.subscription) {
    blocked = true;
    out.push(['block', `<strong>You have a running plan subscription (${esc(String(chk.subscription).replace('_', ' '))}).</strong> Cancel it first, then come back. Open <a href="#/dashboard/plan">Plan</a> and choose Manage billing.`]);
  }
  if (chk.buyers) {
    blocked = true;
    out.push(['block', `<strong>${chk.buyers === 1 ? 'One of your publications has' : `${chk.buyers} of your publications have`} buyers.</strong> Buyers keep access to what they paid for, so these cannot be deleted here. Contact support at <a href="mailto:${SUPPORT}">${SUPPORT}</a> and we will sort it out with you.`]);
  }
  if (chk.teamMembers) {
    blocked = true;
    out.push(['block', `<strong>Your team still has ${chk.teamMembers === 1 ? 'another member' : `${chk.teamMembers} other members`}.</strong> Deleting your account would end the team's access to its files. Remove your team members or dissolve the team first, in <a href="#/dashboard/team">Dashboard, Team</a>.`]);
  }
  if (chk.seller) {
    out.push(['info', `<strong>Your Stripe seller account is connected.</strong> Deleting your Pagewright account does not close it. Close it separately in Stripe: <a href="${STRIPE_CLOSE}" rel="noopener" target="_blank">how to close a Stripe account</a>.`]);
  }
  box.innerHTML = out.map(([kind, html]) => `<p class="notice-box notice-box--${kind}"${kind === 'block' ? ' role="alert"' : ''}>${html}</p>`).join('');
  btn.disabled = blocked;
}

function openDeleteDialog(c, prof, chk, host) {
  const dlg = document.createElement('dialog');
  dlg.className = 'sheet del';
  dlg.setAttribute('aria-labelledby', 'del-title');
  dlg.innerHTML = `
    <div class="sheet__head">
      <h2 id="del-title">Delete your account?</h2>
      <button class="icon-btn" type="button" data-close aria-label="Close">${icon('close')}</button>
    </div>
    <p class="del__lede">This permanently deletes your profile, publications, files, comments and collections. It cannot be undone. Your sign-in is shared with other reupd services and stays.</p>
    <div class="field del__field">
      <label for="del-confirm">Type your username <strong>${esc(prof.handle)}</strong> to confirm</label>
      <input id="del-confirm" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="del-status">
    </div>
    <p class="meta" id="del-status" role="status" aria-live="polite"></p>
    <p class="form-error" role="alert" hidden></p>
    <div class="sheet__actions">
      <button class="btn" type="button" data-cancel>Cancel</button>
      <button class="btn btn--danger" type="button" data-go disabled>${icon('trash')}Delete everything</button>
    </div>`;
  document.body.append(dlg);
  const input = $('#del-confirm', dlg);
  const go = $('[data-go]', dlg);
  const status = $('#del-status', dlg);
  const err = $('.form-error', dlg);
  let busy = false;
  input.addEventListener('input', () => { go.disabled = busy || input.value.trim().toLowerCase() !== prof.handle; });
  const close = () => { if (!busy) dlg.close(); };
  dlg.addEventListener('click', (e) => { if (e.target.closest('[data-close], [data-cancel]') || e.target === dlg) close(); });
  dlg.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
  dlg.addEventListener('close', () => dlg.remove());
  go.addEventListener('click', async () => {
    if (input.value.trim().toLowerCase() !== prof.handle) return;
    busy = true;
    err.hidden = true;
    go.disabled = true; input.disabled = true;
    try {
      await c.deleteMyAccount((msg) => { status.textContent = `${msg}...`; });
      busy = false;
      dlg.close();
      location.hash = '#/account-deleted';
    } catch (ex) {
      console.error(ex);
      busy = false;
      input.disabled = false;
      go.disabled = input.value.trim().toLowerCase() !== prof.handle;
      status.textContent = '';
      err.textContent = `${ex?.message || 'Something went wrong.'} You can try again. Anything already deleted stays deleted.`;
      err.hidden = false;
    }
  });
  dlg.showModal();
  input.focus();
  return dlg;
}

/** The page shown after the account is deleted and the browser is signed out. */
export function accountDeleted(main) {
  setTitle('Account deleted');
  main.innerHTML = `
  <div class="wrap not-found">
    <p class="kicker">Account deleted</p>
    <h1>Your Pagewright data is gone.</h1>
    <p>Your profile, publications, files, comments and collections have been deleted, and you are signed out of this browser. Your sign-in is shared with other reupd services and stays, so those keep working.</p>
    <p>If you connected a Stripe seller account, close it in Stripe too: <a href="${STRIPE_CLOSE}" rel="noopener">how to close a Stripe account</a>. Questions? <a href="mailto:${SUPPORT}">${SUPPORT}</a>.</p>
    <a class="btn btn--primary" href="#/">Back to the home page</a>
  </div>`;
  return null;
}
