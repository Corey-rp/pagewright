// Content pages: Features, Use cases, Resources (guides) and the Help center.
// Plain data plus small renderers; everything is written for Pagewright as it works today.
import { esc, setTitle, $, $$ } from './ui.js';

const tag = (plan) => (plan ? ` <span class="tag-pro">${plan}</span>` : '');
const cta = `<section class="content-cta">
  <h2>Put your next issue on the shelf.</h2>
  <p>Publishing is free. Add a PDF or a stack of photos and share the link in a few minutes.</p>
  <div class="content-cta__btns"><a class="btn btn--primary" href="#/upload">Publish</a><a class="btn" href="#/pricing">See plans</a></div>
</section>`;

// ------------------------------------------------------------------ features
const FEATURE_GROUPS = [
  {
    id: 'publish', title: 'Publish from what you already have', img: 'images/open-book-chair.jpg',
    alt: 'A photo book lying open on an upholstered chair',
    items: [
      ['PDFs, photos and video', 'Drop in a PDF, a folder of photos or a short video. Pages are prepared in your browser, so big files never wait on a server to convert.'],
      ['Link pages', 'Add a YouTube, Vimeo, Instagram, TikTok, X, Spotify or SoundCloud link as its own page, playable inside the book.'],
      ['Reorder and replace', 'Drag pages into a new order, add more or remove some after publishing. Readers keep the same link.'],
      ['Clickable links', 'Draw a box over part of a page and send readers to your shop, a booking page or another page of the book.', 'Starter'],
    ],
  },
  {
    id: 'read', title: 'A reader people enjoy', img: 'images/samples/t2.jpg', alt: 'A rocky coastline and town by the sea, from the Saltwater Towns sample magazine',
    items: [
      ['Real page turns', 'Pages curl and turn like paper, with an optional page sound. A single page on phones, a spread on wider screens.'],
      ['Scroll mode', 'Readers who prefer it can switch to one long column of pages.'],
      ['Zoom and full screen', 'Pinch or use the buttons to read the small print. Sharp pages from PDFs, even zoomed in.'],
      ['Comments and pinned notes', 'Readers can comment under a publication or pin a note to a spot on a page. You can turn comments off.'],
    ],
  },
  {
    id: 'share', title: 'Share it anywhere',
    items: [
      ['Links and embeds', 'A link for every publication and an embed code for your own website, both free.'],
      ['Downloads', 'Let readers save a PDF of the book or the original file, or switch downloads off.'],
      ['Promo kit', 'Square and story images made from your cover, ready for social posts.', 'Pro'],
      ['Collections', 'Group publications into shelves on your profile, such as issues, seasons or clients.'],
    ],
  },
  {
    id: 'control', title: 'Decide who sees it',
    items: [
      ['Public', 'On the shelf, in search and on your profile.'],
      ['Unlisted', 'Left off the shelf and your profile. Anyone you send the link to can read it.', 'Starter'],
      ['Private', 'Only you, signed in. The files move to locked storage and links stop working.', 'Pro'],
    ],
  },
  {
    id: 'stats', title: 'See what gets read', img: 'images/samples/c3.jpg', alt: 'A white mug on a blue backdrop, from the Low Tide Pottery sample catalogue',
    items: [
      ['Views', 'A running count for every publication, on every plan.'],
      ['Readers over time', 'Readers per day, how many pages they read and how long they stay.', 'Starter'],
      ['Every page', 'Readers on each page and the page where they stop, so you know what holds attention.', 'Pro'],
    ],
  },
];

export function features(main) {
  setTitle('Features');
  main.innerHTML = `
  <div class="wrap content">
    <header class="page-head content-head">
      <p class="kicker">Features</p>
      <h1>Everything between the PDF and the reader.</h1>
      <p>Pagewright turns files you already make into books people page through, then helps you share them and see what gets read.</p>
    </header>
    ${FEATURE_GROUPS.map((g, i) => `
    <section class="feat${g.img ? ' feat--img' : ''}${i % 2 ? ' feat--flip' : ''}" id="${g.id}" aria-labelledby="f-${g.id}">
      ${g.img ? `<img class="feat__img" src="${g.img}" alt="${esc(g.alt)}" loading="lazy">` : ''}
      <div class="feat__body">
        <h2 id="f-${g.id}">${g.title}</h2>
        <dl class="feat__list">${g.items.map(([t, d, plan]) => `<div><dt>${t}${tag(plan)}</dt><dd>${d}</dd></div>`).join('')}</dl>
      </div>
    </section>`).join('')}
    <p class="meta content-note">Starter and Pro features are marked. <a class="text-link" href="#/pricing">Compare plans</a>.</p>
    ${cta}
  </div>`;
  return null;
}

// ------------------------------------------------------------------ use cases
const CASES = [
  {
    slug: 'magazines', name: 'Magazines and zines', img: 'images/samples/t1.jpg', alt: 'The cover of the Saltwater Towns sample travel magazine',
    lede: 'Give every issue a home on the web that reads like the printed one.',
    points: ['Publish the print PDF as it is, spreads and all.', 'Group issues into a collection per year or series.', 'Embed the latest issue on your own site.', 'See which features readers finish and where they stop.'],
    steps: ['Export the print PDF with single pages, not spreads.', 'Publish it and add it to your issues collection.', 'Share the link in your newsletter and social posts.'],
  },
  {
    slug: 'catalogues', name: 'Catalogues and lookbooks', img: 'images/samples/c1.jpg', alt: 'The cover of the Low Tide Pottery sample catalogue',
    lede: 'Let customers browse the season like a printed catalogue, then buy in one click.',
    points: ['Draw links over products that go straight to your shop.', 'Turn off downloads if you prefer customers stay online.', 'Use the promo kit for launch posts.', 'Unlisted previews for wholesale buyers.'],
    steps: ['Publish the catalogue PDF or product photos.', 'Open Links in your dashboard and draw a box over each product.', 'Share the link, or embed it on your shop homepage.'],
  },
  {
    slug: 'food', name: 'Menus and recipe books', img: 'images/samples/r1.jpg', alt: 'The cover of the Weeknight Table sample recipe book',
    lede: 'A menu or recipe collection that guests can flip through on their phone.',
    points: ['Pages read well on phones, one at a time.', 'Swap pages when the menu changes and keep the same link and QR code.', 'Link dishes to your booking or ordering page.', 'Add a short video page from YouTube or Vimeo.'],
    steps: ['Publish the menu as a PDF or photos.', 'Print the publication link on table cards.', 'Use Edit pages to replace pages when the menu changes.'],
  },
  {
    slug: 'portfolios', name: 'Portfolios', img: 'images/open-book-chair.jpg', alt: 'A photo book lying open on an upholstered chair',
    lede: 'Show work as a sequence, the way you would hand someone a printed book.',
    points: ['Photos keep their quality and can be zoomed.', 'Private drafts that only you can open.', 'Unlisted versions tailored to one client.', 'A profile page with all your books, sorted into collections.'],
    steps: ['Add your images in the order you want them seen.', 'Keep it private while you work on it.', 'Make it public or unlisted when it is ready to send.'],
  },
  {
    slug: 'property', name: 'Property brochures', img: 'images/open-magazine-table.jpg', alt: 'A magazine lying open on a wooden table next to a potted plant',
    lede: 'Brochures for homes and developments that buyers can open from any listing.',
    points: ['One link per property for listings, emails and QR codes.', 'Link floor plans and booking forms from the page.', 'Unlisted brochures for off-market homes.', 'See how many people opened each brochure.'],
    steps: ['Publish the brochure PDF.', 'Draw links to the viewing booking page.', 'Add the link to the listing and the window card.'],
  },
  {
    slug: 'schools', name: 'Schools and newsletters', img: 'images/hero-magazine-coffee.jpg', alt: 'An open magazine beside a cup of black coffee and white tulips on a pale table',
    lede: 'Newsletters, prospectuses and yearbooks families can read anywhere.',
    points: ['Free to publish and free to read, with no app.', 'Unlisted newsletters for families only.', 'Comments can be switched off per publication.', 'A collection for each school year.'],
    steps: ['Publish the newsletter PDF.', 'Choose Unlisted if it is for families only.', 'Send the link in your usual email.'],
  },
];

export function useCases(main, slug = null) {
  const c = slug ? CASES.find((x) => x.slug === slug) : null;
  if (slug && !c) { location.hash = '#/use-cases'; return null; }
  if (!c) {
    setTitle('Use cases');
    main.innerHTML = `
    <div class="wrap content">
      <header class="page-head content-head">
        <p class="kicker">Use cases</p>
        <h1>Made for things people page through.</h1>
        <p>Magazines, catalogues, menus, portfolios, brochures and newsletters. Here is how people use Pagewright for each.</p>
      </header>
      <ul class="cases">${CASES.map((x) => `<li><a class="case" href="#/use-cases/${x.slug}">
        <img src="${x.img}" alt="" loading="lazy">
        <span class="case__name">${x.name}</span>
        <span class="case__lede">${x.lede}</span></a></li>`).join('')}</ul>
      ${cta}
    </div>`;
    return null;
  }
  setTitle(c.name);
  main.innerHTML = `
  <div class="wrap content">
    <article class="case-page">
      <header class="case-page__head">
        <div>
          <p class="kicker"><a href="#/use-cases">Use cases</a></p>
          <h1>${c.name}</h1>
          <p class="case-page__lede">${c.lede}</p>
          <a class="btn btn--primary" href="#/upload">Publish yours</a>
        </div>
        <img src="${c.img}" alt="${esc(c.alt)}">
      </header>
      <div class="case-page__cols">
        <section aria-labelledby="cp-why"><h2 id="cp-why">What helps</h2><ul class="ticks">${c.points.map((p) => `<li>${p}</li>`).join('')}</ul></section>
        <section aria-labelledby="cp-how"><h2 id="cp-how">Set it up</h2><ol class="steps">${c.steps.map((p) => `<li>${p}</li>`).join('')}</ol></section>
      </div>
      <nav class="case-page__more" aria-label="More use cases"><p class="kicker">More use cases</p>
        <ul>${CASES.filter((x) => x !== c).map((x) => `<li><a href="#/use-cases/${x.slug}">${x.name}</a></li>`).join('')}</ul></nav>
    </article>
  </div>`;
  return null;
}

// ------------------------------------------------------------------ resources (guides)
const GUIDES = [
  {
    slug: 'prepare-a-pdf', title: 'Preparing a PDF that reads well as a flipbook', minutes: 4, topic: 'Publishing',
    body: [
      ['p', 'Most print PDFs work as they are. A few small choices make the result look sharper and turn more naturally.'],
      ['h', 'Export single pages, not spreads'],
      ['p', 'Pagewright puts facing pages side by side for you. If your PDF already has two pages on each sheet, the book shows spreads inside spreads. In InDesign, Affinity or Canva, choose single pages when you export.'],
      ['h', 'Keep the cover as page one'],
      ['p', 'The first page shows alone as the cover, then pages pair up. If the inside spreads look misaligned, check for a missing inside cover and add a blank page after the cover.'],
      ['h', 'Mind the file size'],
      ['p', 'Free accounts take files up to 50 MB. Exporting images at 150 to 200 pixels per inch usually keeps a 40-page magazine well under that and still sharp when zoomed.'],
      ['h', 'Leave bleed and crop marks out'],
      ['p', 'Printer marks and bleed show on screen as white edges and lines. Export without them.'],
    ],
  },
  {
    slug: 'more-readers', title: 'Getting more readers from every post', minutes: 3, topic: 'Sharing',
    body: [
      ['p', 'A flipbook link is easy to share but easy to scroll past. These habits help people stop and open it.'],
      ['h', 'Lead with a page, not the cover'],
      ['p', 'Your best spread often sells the issue better than the cover. Share a link to a page directly: open the book at that page and copy the address from the browser.'],
      ['h', 'Use an image made for the feed'],
      ['p', 'The promo kit makes square and story images from your cover with the title and a clear call to read. Post the image with the link in the caption or as a link sticker.'],
      ['h', 'Embed it where people already are'],
      ['p', 'An embed on your own homepage or blog turns visitors into readers without sending them away.'],
      ['h', 'Post more than once'],
      ['p', 'Share at launch, again with a favourite page a few days later, and once more when you add it to a collection.'],
    ],
  },
  {
    slug: 'read-your-statistics', title: 'Reading your statistics', minutes: 3, topic: 'Statistics',
    body: [
      ['p', 'The Statistics page in your dashboard shows how people read, not only how many opened a link.'],
      ['h', 'Views and readers'],
      ['p', 'A view is counted each time someone opens a publication. A reader is a visit that turned to at least one page. Your own visits are never counted.'],
      ['h', 'Pages read and time'],
      ['p', 'Pages per reader and time per reader are averages over the period you choose. A short time with many pages often means people are skimming for something specific.'],
      ['h', 'Where readers stop'],
      ['p', 'On Pro, each publication shows readers on every page and the furthest page each reader reached. A sharp drop after a page is worth a look: a dense page, a weak headline or an ad spread.'],
      ['h', 'Days follow UTC'],
      ['p', 'Days start at midnight UTC, so late evening readers in the Americas count toward the next day.'],
    ],
  },
  {
    slug: 'link-a-catalogue', title: 'Linking a catalogue to your shop', minutes: 3, topic: 'Links',
    body: [
      ['p', 'Clickable links turn a catalogue into a storefront: readers tap a product and land on its page in your shop.'],
      ['h', 'Draw the boxes'],
      ['p', 'In your dashboard, open Links next to the catalogue. Pick a page, drag a box over a product and paste the product address. Save the page before moving on.'],
      ['h', 'Jump within the book'],
      ['p', 'Choose Another page instead of a web address to link a contents page to each section.'],
      ['h', 'Check on a phone'],
      ['p', 'Boxes keep their place at any size, but a small box is hard to tap. Make boxes at least the size of a fingertip on a phone screen.'],
      ['h', 'Links stay when you reorder'],
      ['p', 'Links belong to the page, so moving the page in Edit pages keeps its links. Links to another page point at a page number, so check them after reordering.'],
    ],
  },
];

export function resources(main, slug = null) {
  const g = slug ? GUIDES.find((x) => x.slug === slug) : null;
  if (slug && !g) { location.hash = '#/resources'; return null; }
  if (!g) {
    setTitle('Resources');
    main.innerHTML = `
    <div class="wrap content">
      <header class="page-head content-head">
        <p class="kicker">Resources</p>
        <h1>Guides for better flipbooks.</h1>
        <p>Short, practical reads on preparing files, finding readers and making sense of your numbers. For how-to questions, see the <a href="#/help">Help center</a>.</p>
      </header>
      <ol class="guides">${GUIDES.map((x) => `<li><a class="guide" href="#/resources/${x.slug}">
        <span class="guide__topic">${x.topic}</span><span class="guide__title">${x.title}</span><span class="guide__time">${x.minutes} min read</span></a></li>`).join('')}</ol>
      ${cta}
    </div>`;
    return null;
  }
  setTitle(g.title);
  main.innerHTML = `
  <div class="wrap content">
    <article class="article">
      <p class="kicker"><a href="#/resources">Resources</a> / ${g.topic}</p>
      <h1>${g.title}</h1>
      <p class="meta">${g.minutes} min read</p>
      ${g.body.map(([k, t]) => (k === 'h' ? `<h2>${t}</h2>` : `<p>${t}</p>`)).join('')}
      <nav class="article__more" aria-label="More guides"><p class="kicker">More guides</p>
        <ul>${GUIDES.filter((x) => x !== g).map((x) => `<li><a href="#/resources/${x.slug}">${x.title}</a></li>`).join('')}</ul></nav>
    </article>
  </div>`;
  return null;
}

// ------------------------------------------------------------------ help center
const HELP = [
  ['start', 'Getting started', [
    ['create-account', 'Creating an account', 'Choose Sign in at the top of any page, then Create an account. Use your email and a password, or ask for a sign-in link by email. Reading never needs an account; publishing and commenting do.'],
    ['first-publication', 'Publishing your first book', 'Choose Publish, add a PDF, photos, a video or a link, and put the pages in order. Give it a title and category, choose who can see it, then Publish. Pages are prepared in your browser before they upload, so keep the tab open until it finishes.'],
    ['file-types', 'Which files can I use?', 'PDF files, JPEG, PNG, WebP, GIF and AVIF photos, MP4, WebM and MOV videos, and links from YouTube, Vimeo, Instagram, TikTok, X, Spotify and SoundCloud. HEIC photos are not supported yet: convert them to JPEG first.'],
    ['username', 'Choosing your username', 'Your username sets your profile address. Change it in Profile settings. Old profile links stop working when you change it, so update any you have shared.'],
  ]],
  ['publishing', 'Publishing and editing', [
    ['edit-details', 'Changing the title, description or category', 'Open your Dashboard, find the publication and choose Edit. Changes show to readers straight away.'],
    ['edit-pages', 'Adding, removing or reordering pages', 'In your Dashboard choose Edit pages next to the publication. Drag pages into order, add new files or remove pages, then Save. The link and the statistics stay the same.'],
    ['file-size', 'My file is too big', 'Free accounts take files up to 50 MB each. For PDFs, export images at 150 to 200 pixels per inch. For video, trim it or export as 720p H.264 MP4. Starter allows 100 MB and Pro 500 MB.'],
    ['delete', 'Deleting a publication', 'Choose Delete in your Dashboard or on the publication page. This removes it for everyone, with its files and comments, and cannot be undone.'],
  ]],
  ['sharing', 'Sharing and embedding', [
    ['share-link', 'Sharing a link', 'Every publication page has a Share section with its link and buttons for common networks. To share a particular page, open the book at that page and copy the address from your browser.'],
    ['embed', 'Embedding on your website', 'Copy the embed code from the Share section and paste it into your site as HTML. The embed is a full reader that adjusts to its width.'],
    ['downloads', 'Letting readers download', 'Allow download in the publication settings lets readers save a PDF of the book, and the original file when it is one PDF or one video. You can always download your own.'],
    ['promo-kit', 'Using the promo kit', 'On Pro, choose Promo kit next to a publication in your Dashboard. Download the square image for feeds or the tall one for stories, and add the publication link to your post.'],
  ]],
  ['privacy', 'Privacy and visibility', [
    ['visibility', 'Public, unlisted and private', 'Public publications appear on the shelf, in search and on your profile. Unlisted ones are left out of all of those, but anyone with the link or an embed can read them (Starter and above). Private ones only open for you when signed in, and their files move to locked storage (Pro).'],
    ['change-visibility', 'Changing who can see a publication', 'In your Dashboard choose Edit, pick Public, Unlisted or Private, and Save. Switching to or from private moves the files, which can take a few seconds for large books. If it stops partway, save again to finish.'],
    ['already-shared', 'What happens to links I already shared?', 'Unlisted keeps old links working. Private stops them: people who open an old link see that the publication was not found. Copies people already downloaded cannot be recalled.'],
    ['comments-off', 'Turning comments off', 'Open the publication page while signed in and switch comments off in the comments section. Comments already posted stay visible; readers just cannot add new ones. You can still remove any comment.'],
  ]],
  ['stats', 'Statistics', [
    ['what-counts', 'What counts as a view or a reader?', 'A view is counted when someone opens a publication, once per browser session. A reader is a visit that turned to at least one page. Your own visits and private publications are not counted.'],
    ['plans-stats', 'Which statistics come with my plan?', 'Every plan shows view counts. Starter adds readers over the last 30 days, pages per reader and time per reader. Pro adds all-time history, readers on each page and where readers stop.'],
    ['privacy-stats', 'Do statistics track readers?', 'No. Statistics store which pages were shown during a visit and how long it lasted. No account, IP address or browser details are kept with them.'],
  ]],
  ['collections', 'Collections and links', [
    ['collections', 'Creating a collection', 'In your Dashboard open Collections, give the collection a name and choose Create. Then choose publications to add and put them in order. Collections show as tabs on your profile. Free accounts can have up to 3.'],
    ['links', 'Adding clickable links to a page', 'In your Dashboard choose Links next to a publication. Drag a box over part of a page, choose a web address or another page, and Save the page. Links work on photo and PDF pages (Starter and above).'],
    ['links-safety', 'Which web addresses can I link to?', 'Addresses starting with https:// or http://, and email addresses. Links always open in a new tab.'],
  ]],
  ['account', 'Account and plans', [
    ['plan', 'Seeing your plan', 'Your plan shows in the account menu at the top right, in Profile settings and under Plan in your Dashboard.'],
    ['upgrade', 'Upgrading', 'Starter, Pro and Team are not on sale yet. When they are, you will be able to upgrade from the Plan page in your Dashboard.'],
    ['password', 'Resetting your password', 'On the sign-in page choose Forgot password and follow the email. If the email does not arrive within a few minutes, check spam, then try a sign-in link instead.'],
  ]],
  ['trouble', 'Troubleshooting', [
    ['blank-pages', 'Pages look blank or load slowly', 'Large pages load as you reach them. On a slow connection give them a moment, or switch to scroll mode, which loads pages one after another.'],
    ['video', 'A video will not play', 'MOV files from iPhones often use HEVC, which many browsers on Windows and Android cannot play. Export as MP4 (H.264) and upload it again.'],
    ['upload-failed', 'An upload stopped partway', 'Nothing is kept from a failed upload, so publish again. Keep the tab open and the device awake until it finishes.'],
  ]],
];

export function help(main, slug = null) {
  const all = HELP.flatMap(([cat, name, items]) => items.map(([id, q, a]) => ({ cat, catName: name, id, q, a })));
  const art = slug ? all.find((x) => x.id === slug) : null;
  if (slug && !art) { location.hash = '#/help'; return null; }
  if (art) {
    setTitle(art.q);
    const sib = all.filter((x) => x.cat === art.cat && x !== art);
    main.innerHTML = `
    <div class="wrap content">
      <article class="article help-article">
        <p class="kicker"><a href="#/help">Help center</a> / <a href="#/help#${art.cat}">${art.catName}</a></p>
        <h1>${art.q}</h1>
        <p>${art.a}</p>
        ${sib.length ? `<nav class="article__more" aria-label="Related"><p class="kicker">Related</p><ul>${sib.map((x) => `<li><a href="#/help/${x.id}">${x.q}</a></li>`).join('')}</ul></nav>` : ''}
        <p class="meta help-foot">Still stuck? Read the <a href="#/resources">guides</a>, or look through <a href="#/help">all help topics</a>.</p>
      </article>
    </div>`;
    return null;
  }
  setTitle('Help center');
  main.innerHTML = `
  <div class="wrap content">
    <header class="page-head content-head help-head">
      <p class="kicker">Help center</p>
      <h1>How can we help?</h1>
      <div class="help-search">
        <label class="vh" for="help-q">Search help</label>
        <input id="help-q" type="search" placeholder="Search, for example: embed, private, file size" autocomplete="off">
      </div>
      <p class="help-count meta" aria-live="polite"></p>
    </header>
    <div class="help-cats">${HELP.map(([cat, name, items]) => `
      <section class="help-cat" id="${cat}" aria-labelledby="hc-${cat}">
        <h2 id="hc-${cat}">${name}</h2>
        <ul>${items.map(([id, q, a]) => `<li data-text="${esc(`${q} ${a} ${name}`.toLowerCase())}"><a href="#/help/${id}">${q}</a></li>`).join('')}</ul>
      </section>`).join('')}</div>
    <p class="notice help-none" hidden>Nothing matches that. Try a shorter word, or browse the topics.</p>
  </div>`;
  const input = $('#help-q', main);
  const count = $('.help-count', main);
  input.addEventListener('input', () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    $$('.help-cat', main).forEach((sec) => {
      let any = 0;
      $$('li', sec).forEach((li) => {
        const ok = words.every((w) => li.dataset.text.includes(w));
        li.hidden = !ok;
        if (ok) any++;
      });
      sec.hidden = !any;
      shown += any;
    });
    count.textContent = words.length ? `${shown} ${shown === 1 ? 'article' : 'articles'} found` : '';
    $('.help-none', main).hidden = shown > 0;
  });
  if (location.hash.split('#')[2]) $(`#${CSS.escape(location.hash.split('#')[2])}`, main)?.scrollIntoView();
  return null;
}
