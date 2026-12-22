// Content pages: Features, Use cases, Resources (guides) and the Help center.
// Plain data plus small renderers; everything is written for Pagewright as it works today.
import { esc, setTitle, icon, $, $$ } from './ui.js';
import { fileLimitMb, FREE_BOOKS } from './config.js';

// "up to 50 MB each" while every plan has the same limit, otherwise "up to 50 MB each on Free, 100 MB on Starter and 250 MB on Pro and Team".
const fileLimitText = () => {
  const [f, s, p] = ['free', 'starter', 'pro'].map(fileLimitMb);
  return f === s && s === p ? `up to ${f} MB each` : `up to ${f} MB each on Free, ${s} MB on Starter and ${p} MB on Pro and Team`;
};

const tag = (plan) => (plan ? ` <span class="tag-pro">${plan}</span>` : '');
const cta = `<section class="content-cta">
  <h2>Put your next issue on the shelf.</h2>
  <p>Start for free. Add a PDF or a stack of photos and share the link in a few minutes.</p>
  <div class="content-cta__btns"><a class="btn btn--primary" href="#/upload">Publish</a><a class="btn" href="#/pricing">See plans</a></div>
</section>`;

// ------------------------------------------------------------------ features
const FEATURE_GROUPS = [
  {
    id: 'publish', title: 'Publish from what you already have', img: 'images/open-book-chair.jpg', w: 1400, h: 2100,
    alt: 'A photo book lying open on an upholstered chair',
    items: [
      ['PDFs and photos', 'Drop them in and your browser sets the pages.'],
      ['Your own video', 'On a page of the book, or published by itself.', 'Starter'],
      ['Link pages', 'YouTube, Vimeo, Instagram, TikTok, X, Spotify and SoundCloud, inside the book.'],
      ['Reorder and replace', 'Change the pages any time. The link stays the same.'],
      ['Clickable links', 'Draw a box on a page and link it to your shop. Links in your PDF come along.', 'Starter'],
      ['Link safety', 'Readers see where a link goes before it opens.'],
    ],
  },
  {
    id: 'read', title: 'A reader people enjoy', img: 'images/product/phone.webp', w: 780, h: 1560, look: 'phone', alt: 'The Pagewright reader on a phone, showing a painted flower from Night Garden with a comment pinned to it',
    items: [
      ['Real page turns', 'Pages curl like paper, with an optional sound.'],
      ['Scroll mode', 'One long column, for readers who prefer it.'],
      ['Search and read as text', 'Find a word in a PDF book, or read it in large type.'],
      ['Accessibility settings', 'Bigger text, stronger contrast and less motion.'],
      ['Zoom and full screen', 'Pinch in to read the small print.'],
      ['Comments and pinned notes', 'Readers can pin a note to a page, if you let them.'],
    ],
  },
  {
    id: 'share', title: 'Share it anywhere', img: 'images/product/share.webp', w: 1320, h: 1220, look: 'panel', alt: 'The share panel on a publication page: a link, an embed code, buttons to post it and a QR code',
    items: [
      ['Links and embeds', 'A link and an embed code for every publication.'],
      ['QR codes', 'For posters, menus and tickets.'],
      ['Downloads', 'Let readers save a PDF, or switch it off.'],
      ['Promo kit', 'Share images made from your cover.', 'Pro'],
      ['GIF maker', 'Your pages turning, as an animated GIF.', 'Pro'],
      ['Collections', 'Shelves for your issues, seasons or clients.'],
    ],
  },
  {
    id: 'control', title: 'Decide who sees it',
    items: [
      ['Public', 'On the shelf, in search and on your profile.'],
      ['Unlisted', 'Only people with the link.', 'Starter'],
      ['Password', 'The link, plus a password you choose.', 'Pro'],
      ['Private', 'Only you, signed in.', 'Pro'],
    ],
  },
  {
    id: 'stats', title: 'See what gets read',
    items: [
      ['Views', 'How often each publication is opened.', 'Pro'],
      ['Readers over time', 'Readers per day, and how long they stay.', 'Starter'],
      ['Every page', 'Which pages get read, and where readers stop.', 'Pro'],
      ['Link clicks', 'Which links your readers open.', 'Pro'],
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
      <p>Turn files you already have into books people page through.</p>
    </header>
    <figure class="feat-hero"><img src="images/product/reader.webp" alt="The Pagewright reader open at a spread of Night Garden, with page controls, zoom, comments and sharing" width="1600" height="1075" decoding="async"><figcaption>The reader, open at Night Garden. <a class="text-link" href="#/read/ca984a74-43df-44e0-9b6f-327fed3f29db">Turn the pages yourself</a></figcaption></figure>
    ${FEATURE_GROUPS.map((g, i) => `
    <section class="feat${g.img ? ' feat--img' : ''}${i % 2 ? ' feat--flip' : ''}" id="${g.id}" aria-labelledby="f-${g.id}">
      ${g.img ? `<img class="feat__img${g.look ? ` feat__img--${g.look}` : ''}" src="${g.img}" alt="${esc(g.alt)}" width="${g.w}" height="${g.h}" loading="lazy" decoding="async">` : ''}
      <div class="feat__body">
        <h2 id="f-${g.id}">${g.title}</h2>
        <dl class="feat__list">${g.items.map(([t, d, plan]) => `<div><dt>${t}${tag(plan)}</dt><dd>${d}</dd></div>`).join('')}</dl>
      </div>
    </section>`).join('')}
    <p class="meta content-note">Everything without a tag is on every plan, and Team has it all. <a class="text-link" href="#/pricing">Compare plans</a>.</p>
    ${cta}
  </div>`;
  return null;
}

// ------------------------------------------------------------------ use cases
const CASES = [
  {
    slug: 'magazines', name: 'Magazines and zines', img: 'images/open-magazine-table.jpg', w: 1400, h: 2100, alt: 'A magazine lying open on a wooden table next to a potted plant',
    lede: 'Give every issue a home on the web that reads like the printed one.',
    points: ['Publish each issue from the PDF you already send to print.', 'Group issues into a collection per year or series.', 'Embed the latest issue on your own site.', ['See which features readers finish and where they stop.', 'Pro']],
    steps: ['Export the print PDF with single pages, not spreads.', 'Publish it and add it to your issues collection.', 'Share the link in your newsletter and social posts.'],
  },
  {
    slug: 'catalogues', name: 'Catalogues and lookbooks', img: 'images/samples/c1.jpg', w: 1200, h: 1387, alt: 'The cover of the Low Tide Pottery sample catalogue',
    lede: 'Let customers browse the season like a printed catalogue, then buy in one click.',
    points: [['Draw links over products that go straight to your shop.', 'Starter'], 'Turn off downloads if you prefer customers stay online.', ['Use the promo kit for launch posts.', 'Pro'], ['Unlisted previews for wholesale buyers.', 'Starter']],
    steps: ['Publish the catalogue PDF or product photos.', ['Open Links in your dashboard and draw a box over each product.', 'Starter'], 'Share the link, or embed it on your shop homepage.'],
  },
  {
    slug: 'food', name: 'Menus and recipe books', img: 'images/samples/r1.jpg', w: 1200, h: 1583, alt: 'The cover of the Weeknight Table sample recipe book',
    lede: 'A menu or recipe collection that guests can flip through on their phone.',
    points: ['Pages read well on phones, one at a time.', 'Swap pages when the menu changes and keep the same link and QR code.', ['Link dishes to your booking or ordering page.', 'Starter'], 'Add a short video page from YouTube or Vimeo.'],
    steps: ['Publish the menu as a PDF or photos.', 'Print the publication link on table cards.', 'When the menu changes, use Replace the PDF. The printed code still works.'],
  },
  {
    slug: 'portfolios', name: 'Portfolios', img: 'images/open-book-chair.jpg', w: 1400, h: 2100, alt: 'A photo book lying open on an upholstered chair',
    lede: 'Show work as a sequence, the way you would hand someone a printed book.',
    points: ['Photos keep their quality and can be zoomed.', ['Private drafts that only you can open.', 'Pro'], ['Unlisted versions tailored to one client.', 'Starter'], 'A profile page with all your books, sorted into collections.'],
    steps: ['Add your images in the order you want them seen.', ['Keep it private while you work on it.', 'Pro'], 'Make it public or unlisted when it is ready to send.'],
  },
  {
    slug: 'property', name: 'Property brochures', img: 'images/samples/t1.jpg', w: 1200, h: 674, alt: 'Colourful houses along the shore of a coastal town, from the Saltwater Towns sample magazine',
    lede: 'Brochures for homes and developments that buyers can open from any listing.',
    points: ['One link per property for listings, emails and QR codes.', ['Link floor plans and booking forms from the page.', 'Starter'], ['Unlisted brochures for off-market homes.', 'Starter'], ['See how many people opened each brochure.', 'Pro']],
    steps: ['Publish the brochure PDF.', ['Draw links to the viewing booking page.', 'Starter'], 'Add the link to the listing and the window card.'],
  },
  {
    slug: 'schools', name: 'Schools and newsletters', img: 'images/hero-magazine-coffee.jpg', w: 2200, h: 1467, alt: 'An open magazine beside a cup of black coffee and white tulips on a pale table',
    lede: 'Newsletters, prospectuses and yearbooks families can read anywhere.',
    points: ['Families read without an app or an account.', ['Unlisted newsletters for families only.', 'Starter'], 'Comments can be switched off per publication.', 'A collection for each school year.'],
    steps: ['Publish the newsletter PDF.', ['Choose Unlisted if it is for families only.', 'Starter'], 'Send the link in your usual email.'],
  },
  {
    slug: 'reports', name: 'Reports and proposals', img: 'images/cases/reports.jpg', w: 1400, h: 1050, alt: 'A printed page with a bar chart and a pie chart beside a red ring binder',
    lede: 'Annual reports, proposals and pitch documents that people open instead of saving for later.',
    points: ['One link that opens in the browser, with nothing to download first.', ['A password, so only your client can open it. No account needed.', 'Pro'], ['See which pages were read and where readers stopped.', 'Pro'], ['Your logo and colours in the reader.', 'Pro']],
    steps: ['Export the report or slides as a PDF and publish it.', ['Choose Password or Private if it is confidential.', 'Pro'], 'Send the link. If a figure changes, swap the page and the link stays the same.'],
  },
  {
    slug: 'ebooks', name: 'Ebooks and paid guides', img: 'images/cases/ebooks.jpg', w: 1400, h: 1050, alt: 'A tablet lying on a small round table beside a pale sofa',
    lede: 'Give a book away to find readers, or sell it straight from its own page.',
    points: [['Set a price and choose how many pages are free to preview.', 'Pro'], ['Payments go to your own Stripe account.', 'Pro'], 'Readers can search the words, or read them as plain text in a larger size.', 'Readers carry on from the page where they stopped.'],
    steps: ['Export your book as a PDF with selectable text.', 'Publish it with a strong cover as page one.', ['Connect Stripe under Sales and set your price.', 'Pro']],
  },
  {
    slug: 'events', name: 'Event programmes', img: 'images/cases/events.jpg', w: 1400, h: 1050, alt: 'A seated audience watching a speaker in a dim hall lit by strings of small lights',
    lede: 'A programme for the conference, concert or fair that is already on every phone in the room.',
    points: ['A QR code for tickets, posters and the front door.', 'Swap a page when the schedule changes, and the QR code still works.', ['Link sessions and sponsors to their own pages.', 'Starter'], ['See which sponsor links people opened.', 'Pro']],
    steps: ['Publish the programme PDF.', 'Download the QR code and print it on tickets and signs.', 'If a time or a speaker changes, use Replace the PDF. The printed code still works.'],
  },
  {
    slug: 'handbooks', name: 'Handbooks and training', img: 'images/cases/handbooks.jpg', w: 1400, h: 1050, alt: 'Three people at a white table in a training session, with laptops open',
    lede: 'Staff handbooks, course packs and manuals that people can find and search.',
    points: ['Search inside the book for the one rule you need.', ['A password for staff or a class, with no accounts to manage.', 'Pro'], 'Add YouTube or Vimeo lessons as pages.', ['Edit together from a shared library.', 'Team']],
    steps: ['Export the handbook as a PDF with bookmarks, so it gets a contents list.', ['Set a password and share it with your group.', 'Pro'], 'Replace pages when a policy changes. Everyone sees the new version.'],
  },
  {
    slug: 'travel', name: 'Travel guides', img: 'images/cases/travel.jpg', w: 1400, h: 1050, alt: 'An atlas open at a world map, with a camera, a compass and banknotes around it',
    lede: 'City guides, itineraries and tour brochures to page through before the trip and on the way.',
    points: ['Full-page photos, with zoom for the maps.', ['Link hotels, tickets and map pins from the page.', 'Starter'], ['An unlisted itinerary for each group of travellers.', 'Starter'], 'A collection for each region or season.'],
    steps: ['Publish your guide as a PDF, or as photos in order.', ['Draw links over the places people can book.', 'Starter'], 'Send the link with the booking, or embed it on your site.'],
  },
  {
    slug: 'weddings', name: 'Weddings and photo albums', img: 'images/cases/weddings.jpg', w: 1400, h: 1050, pos: '88% 50%', alt: 'A wedding album open at its first photo, a couple in front of a tall doorway',
    lede: 'An album the whole family can open, wherever they live.',
    points: ['Drop in the photos and drag them into order.', ['Keep it to the family with a password.', 'Pro'], 'Guests can leave a comment, or pin a note to a photo.', ['Add a short film from the day.', 'Starter']],
    steps: ['Choose your best photos and publish them as a book.', ['Choose Unlisted, or set a password with Pro.', 'Starter'], 'Send the link to guests, or print the QR code on the thank-you cards.'],
  },
];

// A use-case line is text, or [text, plan] for a paid feature, tagged like the Features page.
const caseLine = (p) => (Array.isArray(p) ? `${p[0]}${tag(p[1])}` : p);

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
        <p>From magazines and menus to reports, ebooks and wedding albums. Choose one to see what helps and how to set it up.</p>
      </header>
      <ul class="cases">${CASES.map((x) => `<li><a class="case" href="#/use-cases/${x.slug}">
        <img src="${x.img}" alt="" width="${x.w}" height="${x.h}"${x.pos ? ` style="object-position:${x.pos}"` : ''} loading="lazy" decoding="async">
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
        <img src="${c.img}" alt="${esc(c.alt)}" width="${c.w}" height="${c.h}"${c.pos ? ` style="object-position:${c.pos}"` : ''}>
      </header>
      <div class="case-page__cols">
        <section aria-labelledby="cp-why"><h2 id="cp-why">What helps</h2><ul class="ticks">${c.points.map((p) => `<li>${caseLine(p)}</li>`).join('')}</ul></section>
        <section aria-labelledby="cp-how"><h2 id="cp-how">Set it up</h2><ol class="case-steps">${c.steps.map((p) => `<li>${caseLine(p)}</li>`).join('')}</ol></section>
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
      ['p', `Files can be ${fileLimitText()}. Exporting images at 150 to 200 pixels per inch usually keeps a 40-page magazine well under that and still sharp when zoomed.`],
      ['h', 'Keep the text as text'],
      ['p', 'If you can select the words in your PDF, readers can search them and read them as plain text, and screen readers can read them aloud. A scan is only a picture: run text recognition (OCR) on it first. Export with bookmarks or a table of contents switched on, and the book gets a contents list too.'],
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
      ['p', 'View counts come with Pro and Team. A view is counted when someone opens a publication, once per browser session. A reader is a visit that turned to at least one page. Your own visits are never counted.'],
      ['h', 'Pages read and time'],
      ['p', 'Pages per reader and time per reader are averages over the period you choose. A short time with many pages often means people are skimming for something specific.'],
      ['h', 'Where readers stop'],
      ['p', 'On Pro, each publication shows readers on every page and the furthest page each reader reached. A sharp drop after a page is worth a look: a dense page, a weak headline or an ad spread.'],
      ['h', 'Days follow UTC'],
      ['p', 'Days start at midnight UTC, so late evening readers in the Americas count toward the next day.'],
      ['h', 'Take it into a spreadsheet'],
      ['p', 'On Starter, Pro and Team, choose Download CSV at the top of the Statistics page. The file holds the same numbers for the period you picked: each publication, readers per day and, on Pro and Team, readers on each page and link clicks.'],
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
      ['p', 'Links belong to the page, so moving the page in Edit pages keeps its links. Links to another page follow that page to its new place.'],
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
    ['create-account', 'Creating an account', 'Choose Sign in at the top of any page, then Create an account. Use your email and a password, or ask for a sign-in link by email. If the confirmation email does not arrive, look in spam or junk, then choose Send it again. Reading never needs an account; publishing and commenting do.'],
    ['first-publication', 'Publishing your first book', 'Choose Publish, add a PDF, photos or a link (or your own video, from Starter up), and put the pages in order. Give it a title and category, choose who can see it, then Publish. Pages are prepared in your browser before they upload, so keep the tab open until it finishes.'],
    ['file-types', 'Which files can I use?', 'PDF files, JPEG, PNG, WebP, GIF and AVIF photos, and links from YouTube, Vimeo, Instagram, TikTok, X, Spotify and SoundCloud. Starter, Pro and Team can also upload MP4, WebM and MOV videos. HEIC photos are not supported yet: convert them to JPEG first.'],
    ['username', 'Choosing your username', 'Your username sets your profile address. Change it in Profile settings. Old profile links stop working when you change it, so update any you have shared.'],
  ]],
  ['publishing', 'Publishing and editing', [
    ['edit-details', 'Changing the title, description or category', 'Open your Dashboard, find the publication and choose Edit. Changes show to readers straight away.'],
    ['replace-pdf', 'Replacing the PDF with a new version', 'In your Dashboard choose Edit pages next to the publication, then Choose a PDF under Replace the PDF. You see what changes before you confirm. The link, QR code, embeds, statistics and comments stay the same, and links you added stay on the matching pages. Comes with Starter and above.'],
    ['edit-pages', 'Adding, removing or reordering pages', 'In your Dashboard choose Edit pages next to the publication. Drag pages into order, add new files or remove pages, then Save. The link and the statistics stay the same.'],
    ['pdf-text', 'Search, contents and links from a PDF', 'When you add a PDF, its text, contents list and links come along with the pages. Readers get Search and Read as text in the reader, and Contents if the PDF has bookmarks. Links need Starter or above. For a book you published before, choose Edit pages in your Dashboard, then Bring in. A scanned PDF has no text to bring.'],
    ['file-size', 'My file is too big', `Files can be ${fileLimitText()}. For PDFs, export images at 150 to 200 pixels per inch. For video, trim it or export as 720p H.264 MP4. If your connection drops during a large upload, keep the page open and it carries on by itself.`],
    ['delete', 'Deleting a publication', 'Choose Delete on the publication page, or under More in your Dashboard. This removes it for everyone, with its files and comments, and cannot be undone.'],
  ]],
  ['sharing', 'Sharing and embedding', [
    ['share-link', 'Sharing a link', 'Every publication page has a Share section with its link and buttons for common networks. Public publications show their own cover, title and description when the link is posted. To share a particular page, open the book at that page and copy the address from your browser.'],
    ['embed', 'Embedding on your website', 'Copy the embed code from the Share section and paste it into your site as HTML. The embed is a full reader that adjusts to its width.'],
    ['downloads', 'Letting readers download', 'Allow download in the publication settings lets readers save a PDF of the book, and the original file when it is one PDF or one video. You can always download your own.'],
    ['gif', 'Making a GIF of your pages', 'The GIF maker comes with Pro and Team. Choose Make a GIF on your publication page, or under More in your Dashboard. Pick the pages (up to 20), a width, how long each page shows and a page turn or crossfade, then Make GIF and Download. It is made in your browser; 480 px keeps it small enough for most social posts.'],
    ['promo-kit', 'Using the promo kit', 'On Pro or Team, open More next to a publication in your Dashboard and choose Promo kit. Download the square image for feeds or the tall one for stories, and add the publication link to your post.'],
    ['branding', 'Branding your reader', 'On Pro or Team, open Branding in your Dashboard. Add your logo, pick an accent colour for the reader, hide the Pagewright mark and choose your own back cover with a short line of text and an https link. Changes apply to all your publications and embeds as soon as you save. If you move to a lower plan your settings are kept but readers see the standard reader again.'],
  ]],
  ['privacy', 'Privacy and visibility', [
    ['visibility', 'Public, unlisted, password and private', 'Public publications appear on the shelf, in search and on your profile. Unlisted ones are left out of all of those, but anyone with the link or an embed can read them (Starter and above). Password-protected ones are left out too, and people need a password you choose as well as the link (Pro). Private ones only open for you when signed in (Pro). The files of password-protected and private publications move to locked storage.'],
    ['book-password', 'Putting a password on a publication', 'In your Dashboard choose Edit, pick Password under Who can see it, type a password of at least 8 characters and Save. You can also choose it while publishing. Send the link and the password to your readers yourself, best in two separate messages. They usually type it once per browser and need no account; a book embedded on another website may ask again. The title and your name show on the locked page, so keep secrets out of the title.'],
    ['book-password-change', 'Changing or losing a publication password', 'We store the password scrambled, so nobody can look it up, not even you. To change it, choose Edit in your Dashboard, type a new one and Save. Everyone who had the old one is asked again. Pages someone already has open can keep working for up to 6 hours, and copies people saved cannot be recalled. After 10 wrong tries in 15 minutes a reader has to wait.'],
    ['change-visibility', 'Changing who can see a publication', 'In your Dashboard choose Edit, pick Public, Unlisted, Password or Private, and Save. Switching to or from password or private moves the files, which can take a few seconds for large books. If it stops partway, save again to finish.'],
    ['already-shared', 'What happens to links I already shared?', 'Unlisted keeps old links working. Password keeps them too, but readers have to enter the password first. Private stops them: people who open an old link see that the publication was not found. Copies people already downloaded cannot be recalled.'],
    ['comments-off', 'Turning comments off', 'Open the publication page while signed in and switch comments off in the comments section. Comments already posted stay visible; readers just cannot add new ones. You can still remove any comment.'],
  ]],
  ['stats', 'Statistics', [
    ['what-counts', 'What counts as a view or a reader?', 'A view is counted when someone opens a publication, once per browser session. A reader is a visit that turned to at least one page. Your own visits and private publications are not counted.'],
    ['plans-stats', 'Which statistics come with my plan?', 'Free has no statistics. Starter shows readers over the last 30 days, pages per reader and time per reader. Pro and Team add view counts, all-time history, readers on each page, where readers stop and clicks on each link. On Starter, Pro and Team, Download CSV on the Statistics page saves what you see for the period you chose as a spreadsheet file.'],
    ['link-clicks', 'Counting clicks on your links', 'Open Statistics and choose a publication. Link clicks lists each web or email link with its page, how many readers opened it, and what share of that page\'s readers that is. A reader who clicks the same link twice in one visit counts once. Links that jump to another page of the book are not counted, and neither are your own visits. You see totals only, never which person clicked. Comes with Pro and Team.'],
    ['privacy-stats', 'Do statistics track readers?', 'No. Statistics store which pages were shown during a visit, which of the book\'s links were opened and how long it lasted. No account, IP address or browser details are kept with them.'],
  ]],
  ['collections', 'Collections and links', [
    ['collections', 'Creating a collection', 'In your Dashboard open Collections, give the collection a name and choose Create. Then choose publications to add and put them in order. Collections show as tabs on your profile. Free accounts can have up to 3.'],
    ['links', 'Adding clickable links to a page', 'In your Dashboard choose Links next to a publication. Drag a box over part of a page, choose a web address or another page, and Save the page. Links work on photo and PDF pages (Starter and above). Links that are already in your PDF are added for you.'],
    ['links-safety', 'Which web addresses can I link to?', 'Addresses starting with https:// or http://, and email addresses. Websites we have blocked are refused. Links open in a new tab.'],
    ['links-notice', 'What happens when a reader opens a link?', 'A notice shows which website the link goes to. The reader then opens it or stays. A website we have blocked cannot be opened from the notice. We do not check every website, so take care with passwords and payments on any site. Links to a page in the same publication and email links open without a notice.'],
    ['links-blocked', 'My link is blocked. What can I do?', 'We block a website when it may be unsafe, for example after a report. Your link stays on the page, but nobody can open it. If it is your site, check whether it was hacked: Google Search Console shows known security problems. When it is fixed, or if you think the block is a mistake, write to us through Contact. The link works again once the website is unblocked.'],
    ['links-report', 'Reporting a harmful link', 'Open the link, and in the notice choose Report this link. Say what is wrong and send it. You do not need an account. We look at reports ourselves; a report does not block a link by itself.'],
  ]],
  ['account', 'Account and plans', [
    ['plan', 'Seeing your plan', 'Your plan shows in the account menu at the top right, in Profile settings and under Plan in your Dashboard.'],
    ['how-many', 'How many publications can I have?', `Free holds up to ${FREE_BOOKS} publications at a time. Delete one and you can publish another. Starter, Pro and Team have no limit. Books you add to someone else's team do not use up your own places. If you move back to Free with more than ${FREE_BOOKS}, they all stay published and you can still edit them. You can add a new one when you have fewer than ${FREE_BOOKS}.`],
    ['upgrade', 'Upgrading', 'Open Pricing, choose Starter, Pro or Team, monthly or yearly, and pay by card through Stripe. Your plan switches on within a few seconds of paying. If you switch plans, the unused time on the old plan is credited to your account. The Plan page in your Dashboard shows what you are on and when it renews. Team costs $79 a month and includes 5 members. Each extra member is $15 a month, up to 25 members in total; yearly billing takes 10% off. Choose the number of members on the Team card. Need more than 25? Use Contact us on the Pricing page.'],
    ['team-members', 'Changing how many members a Team pays for', 'Open Plan in your Dashboard and use Change members. Adding members charges your card straight away, pro rata for the rest of the billing period, and the full price applies from the next renewal. Removing members credits the unused time to your account. You cannot go below the people already in your team plus pending invitations: remove people or cancel invitations first.'],
    ['billing', 'Cancelling and changing your card', 'Open Plan in your Dashboard and choose Manage billing. Stripe\'s billing page lets you update your card, download invoices and cancel. After you cancel, your plan stays on until the end of the period you paid for, then your account moves back to Free. Your publications stay published, also when you have more than Free holds.'],
    ['export-data', 'Exporting your data', 'Open Profile settings and choose Export my data. You get one JSON file with your profile, publications and their page lists and file links, comments, collections, purchases, sales and plan status. Links to private publications expire after about six hours.'],
    ['delete-account', 'Deleting your account', 'Open Profile settings, scroll to Delete your Pagewright account and type your username to confirm. It removes your profile, publications, files, comments, collections and branding, and cannot be undone. Cancel any plan under Manage billing first. If people have bought one of your publications, it cannot be deleted here: email reupd.business@gmail.com. Your sign-in is shared with other reupd services and stays. A connected Stripe seller account is not closed by this; close it in Stripe.'],
    ['password', 'Resetting your password', 'On the sign-in page choose Forgot password and follow the email. If the email does not arrive within a few minutes, check spam, then try a sign-in link instead.'],
  ]],
  ['teams', 'Teams', [
    ['team-create', 'Creating a team', 'Teams come with the Team plan, and a new team starts with the number of members your plan pays for. Open Dashboard, Team, give the team a name and an address (3 to 30 lowercase letters, numbers or underscores), and choose Create team. The team gets a public page at #/t/address that lists its public books. You can change the name, address and the short description at any time.'],
    ['team-roles', 'Roles: owner, editor and viewer', 'The owner (you) manages members and invitations and can delete any team book. Editors add books to the team, change pages and details, moderate comments and delete the books they added. Viewers read every team book, including private ones, and see the team statistics. Change a role from the members list at any time.'],
    ['team-invite', 'Inviting people', 'In Dashboard, Team, enter the Pagewright username of the person (the one on their profile, with or without the @) and choose a role. Invitations go to usernames, not email addresses, so only the person who owns that account can see and accept it. They appear at the top of their dashboard once they sign in, and they choose Accept or Decline. Invitations last 14 days. Your plan includes 5 seats; members and pending invitations both take a seat, and you can send up to 20 invitations a day.'],
    ['team-publish', 'Publishing to a team', 'Editors and the owner see a Publish to choice on the Publish page: Personal or the team. Team books belong to the team owner, so they stay with the team if a member leaves. Use the Library switch in the Dashboard to see the team books and the team statistics. The owner can also move one of their own books into the team, or back out, from Publications. Team books cannot be sold, so a book with a price or buyers cannot join a team.'],
    ['team-stats', 'Team statistics', 'Choose the team in the Library switch on Statistics. You see readers for all team books together, and for each one. Visits by people in the team are not counted.'],
    ['team-leave', 'Leaving, removing and downgrading', 'A member can leave from Dashboard, Team, and the owner can remove anyone. They lose access at once; books they added stay with the team. If the owner leaves the Team plan, the team is paused: members cannot see the books or the team page, the owner keeps every book, and everything returns if the Team plan comes back. Dissolving the team turns its books back into the owner\'s personal books. An owner with other members cannot delete their account until the team is empty or dissolved.'],
  ]],
  ['sales', 'Selling and buying', [
    ['sell', 'Selling a publication', 'Selling comes with Pro and Team. Open Dashboard, Sales and connect a Stripe account. Then set a price and how many pages are free to preview, and Save. Readers pay once by card and can read the whole publication on any device. The publication must be public to sell it. If you move to a smaller plan, books already for sale keep selling, but you cannot set or change prices.'],
    ['payouts', 'Getting paid', 'Payments go to your own Stripe account, which pays out to your bank on Stripe\'s schedule. Pagewright keeps 5% of each sale plus the card processing fee (about 2.9% + 30c), so the rest is yours. Open your Stripe dashboard from Dashboard, Sales.'],
    ['buy', 'Buying a publication', 'Open a publication with a price, read the free pages, then choose Buy. You need a free account so the publication stays yours. After paying you come back to the publication, unlocked. Find everything you bought under Purchases in your account menu.'],
    ['refunds', 'Refunds', 'Email reupd.business@gmail.com to ask for a refund. A full refund, or a card dispute, takes the reader\'s access back. Publications that people have bought cannot be deleted, made private or turned back into drafts, so buyers keep what they paid for.'],
  ]],
  ['works', 'Works with', [
    ['embed-wordpress', 'Embedding on WordPress', 'Copy the embed code from the Share section of your publication. In the WordPress editor, add a Custom HTML block where you want the book, paste the code and update the page. On WordPress.com, Custom HTML needs a plan that allows it; on your own WordPress site it always works.'],
    ['embed-squarespace', 'Embedding on Squarespace', 'Copy the embed code from the Share section. In the Squarespace editor, add a Code block where you want the book, paste the code and save. The reader fills the width of the block.'],
    ['embed-wix', 'Embedding on Wix', 'Copy the embed code from the Share section. In the Wix editor choose Add, then Embed code, then Embed HTML. Choose Code, paste it and update, then drag the box to the size you want.'],
    ['embed-shopify', 'Embedding on Shopify', 'Copy the embed code from the Share section. Open the page or product in Shopify, choose Show HTML in the text editor toolbar, paste the code where you want the book and save. Pair it with clickable links so readers can jump straight to products.'],
    ['embed-other', 'Any other website', 'If your site lets you paste HTML, the embed code works there. Look for a block or widget called HTML, Code or Embed. If it only accepts a link, share the publication link instead.'],
  ]],
  ['trouble', 'Troubleshooting', [
    ['blank-pages', 'Pages look blank or load slowly', 'Large pages load as you reach them. On a slow connection give them a moment, or switch to scroll mode, which loads pages one after another.'],
    ['video', 'A video will not play', 'MOV files from iPhones often use HEVC, which many browsers on Windows and Android cannot play. Export as MP4 (H.264) and upload it again.'],
    ['upload-failed', 'An upload stopped partway', 'Nothing is kept from a failed upload, so publish again. Keep the tab open and the device awake until it finishes.'],
  ]],
];

const TOPICS = {
  start: ['flag', 'Make an account and publish your first book.'],
  publishing: ['upload', 'Edit details, change pages and handle big files.'],
  sharing: ['share', 'Links, embeds, downloads and promo images.'],
  privacy: ['lock', 'Choose who can open each publication.'],
  stats: ['chart', 'What the numbers mean and what each plan shows.'],
  collections: ['grid', 'Shelves on your profile and clickable pages.'],
  account: ['user', 'Your plan, upgrades and signing in.'],
  teams: ['user', 'Share a library, roles, invitations and a team page.'],
  sales: ['tag', 'Sell your publications and find the ones you bought.'],
  works: ['code', 'Embed your books on WordPress, Squarespace, Wix and Shopify.'],
  trouble: ['help', 'Blank pages, videos and uploads that stop.'],
};
const POPULAR = ['visibility', 'embed', 'file-size', 'links'];

// Where each answer tells you to go, so the next step is one click away.
const GO = {
  'create-account': ['Sign in or create an account', '#/signin'],
  'first-publication': ['Start publishing', '#/upload'],
  'file-types': ['Start publishing', '#/upload'],
  username: ['Open Profile settings', '#/settings'],
  'edit-details': ['Open your Dashboard', '#/dashboard'],
  'replace-pdf': ['Open your Dashboard', '#/dashboard'],
  'edit-pages': ['Open your Dashboard', '#/dashboard'],
  delete: ['Open your Dashboard', '#/dashboard'],
  'pdf-text': ['Open your Dashboard', '#/dashboard'],
  gif: ['Open your Dashboard', '#/dashboard'],
  'promo-kit': ['Open your Dashboard', '#/dashboard'],
  branding: ['Open Branding', '#/dashboard/branding'],
  'change-visibility': ['Open your Dashboard', '#/dashboard'],
  'book-password': ['Open your Dashboard', '#/dashboard'],
  'book-password-change': ['Open your Dashboard', '#/dashboard'],
  'what-counts': ['Open Statistics', '#/dashboard/stats'],
  'plans-stats': ['Open Statistics', '#/dashboard/stats'],
  'link-clicks': ['Open Statistics', '#/dashboard/stats'],
  collections: ['Open Collections', '#/dashboard/collections'],
  links: ['Open your Dashboard', '#/dashboard'],
  plan: ['See your plan', '#/dashboard/plan'],
  'how-many': ['Compare plans', '#/pricing'],
  upgrade: ['Compare plans', '#/pricing'],
  'team-members': ['Open Plan', '#/dashboard/plan'],
  billing: ['Open Plan', '#/dashboard/plan'],
  'export-data': ['Open Profile settings', '#/settings'],
  'delete-account': ['Open Profile settings', '#/settings'],
  password: ['Go to sign in', '#/signin'],
  'team-create': ['Open Team', '#/dashboard/team'],
  'team-roles': ['Open Team', '#/dashboard/team'],
  'team-invite': ['Open Team', '#/dashboard/team'],
  'team-leave': ['Open Team', '#/dashboard/team'],
  'team-stats': ['Open Statistics', '#/dashboard/stats'],
  sell: ['Open Sales', '#/dashboard/sales'],
  payouts: ['Open Sales', '#/dashboard/sales'],
  refunds: ['Read the refund policy', '#/refunds'],
  'upload-failed': ['Publish again', '#/upload'],
};
// Long answers read better as one opening line and short points than as one block of text.
const answerHtml = (x) => {
  const parts = x.a.split(/(?<=[.!])\s+(?=[A-Z"(])/);
  if (parts.length < 3) return `<p class="help-lead">${x.a}</p>`;
  return `<p class="help-lead">${parts[0]}</p><ul class="help-points">${parts.slice(1).map((p) => `<li>${p}</li>`).join('')}</ul>`;
};
const goLink = (x) => (GO[x.id] ? `<a class="help-go" href="${GO[x.id][1]}">${GO[x.id][0]}${icon('arrow-right')}</a>` : '');

// Previous and next topic, so a reader can keep going without the sidebar.
const pager = (topics, cat) => {
  const i = topics.findIndex((t) => t.cat === cat);
  const prev = topics[i - 1];
  const next = topics[i + 1];
  const card = (t, dir) => `<a class="help-pager__${dir}" href="#/help/topic/${t.cat}" rel="${dir}">
      <small>${dir === 'prev' ? `${icon('arrow-left')}Previous topic` : `Next topic${icon('arrow-right')}`}</small><span>${t.name}</span></a>`;
  return `<nav class="help-pager" aria-label="Other help topics">${prev ? card(prev, 'prev') : '<span></span>'}${next ? card(next, 'next') : `<a class="help-pager__next" href="#/help"><small>All done${icon('arrow-right')}</small><span>Back to the Help center</span></a>`}</nav>`;
};

function helpData() {
  const all = HELP.flatMap(([cat, name, items]) => items.map(([id, q, a]) => ({ cat, catName: name, id, q, a })));
  const topics = HELP.map(([cat, name, items]) => ({ cat, name, icon: TOPICS[cat][0], blurb: TOPICS[cat][1], count: items.length }));
  return { all, topics };
}

const topicNav = (topics, current) => `
  <nav class="help-side" aria-label="Help topics">
    <p class="help-side__title"><a href="#/help">${icon('arrow-left')}Help center</a></p>
    <ul>${topics.map((t) => `<li><a href="#/help/topic/${t.cat}"${t.cat === current ? ' aria-current="true"' : ''}>${icon(t.icon)}<span>${t.name}</span></a></li>`).join('')}</ul>
  </nav>`;

const stuck = () => `<aside class="help-stuck">
    <div><h2>Still stuck?</h2><p>Email <a href="mailto:${LEGAL.email}">${LEGAL.email}</a> with what you tried, or follow a guide that walks through the whole task.</p></div>
    <a class="btn" href="#/resources">Read the guides</a>
  </aside>`;

// On phones the topics are a sideways row: bring the current one into view.
const showCurrent = (main) => {
  const cur = $('.help-side a[aria-current]', main);
  const row = cur?.closest('ul');
  if (row && row.scrollWidth > row.clientWidth) row.scrollLeft += cur.getBoundingClientRect().left - row.getBoundingClientRect().left - 16;
};

export function help(main, slug = null) {
  const { all, topics } = helpData();
  const hashTopic = location.hash.split('#')[2];
  if (!slug && hashTopic && TOPICS[hashTopic]) { location.replace(`#/help/topic/${hashTopic}`); return null; }

  // A topic: every answer in it, opened one at a time.
  if (slug && slug.startsWith('topic/')) {
    const t = topics.find((x) => x.cat === slug.slice(6));
    if (!t) { location.hash = '#/help'; return null; }
    setTitle(`${t.name}: help`);
    const items = all.filter((x) => x.cat === t.cat);
    main.innerHTML = `
    <div class="wrap content help-layout">
      ${topicNav(topics, t.cat)}
      <div class="help-main">
        <header class="help-topic-head">
          <span class="help-icon help-icon--lg">${icon(t.icon)}</span>
          <div><h1>${t.name}</h1><p>${t.blurb}</p></div>
        </header>
        <div class="help-qs">${items.map((x, i) => `
          <details class="help-q"${i === 0 ? ' open' : ''}>
            <summary><span>${x.q}</span>${icon('chevron-down')}</summary>
            <div class="help-q__body">${answerHtml(x)}<p class="help-q__links">${goLink(x)}<a class="help-q__link" href="#/help/${x.id}">Link to this answer</a></p></div>
          </details>`).join('')}</div>
        ${pager(topics, t.cat)}
        ${stuck()}
      </div>
    </div>`;
    showCurrent(main);
    return null;
  }

  // One answer on its own page.
  const art = slug ? all.find((x) => x.id === slug) : null;
  if (slug && !art) { location.hash = '#/help'; return null; }
  if (art) {
    setTitle(art.q);
    const t = topics.find((x) => x.cat === art.cat);
    const sib = all.filter((x) => x.cat === art.cat && x !== art);
    main.innerHTML = `
    <div class="wrap content help-layout">
      ${topicNav(topics, art.cat)}
      <article class="help-main help-article">
        <p class="help-crumb"><a href="#/help">Help center</a>${icon('chevron-right')}<a href="#/help/topic/${art.cat}">${art.catName}</a></p>
        <h1>${art.q}</h1>
        <div class="help-answer"><span class="help-icon">${icon(t.icon)}</span><div>${answerHtml(art)}${goLink(art)}</div></div>
        ${sib.length ? `<section class="help-next" aria-labelledby="hn-title"><h2 id="hn-title">More in ${art.catName}</h2>
          <ul>${sib.map((x) => `<li><a href="#/help/${x.id}"><span>${x.q}</span>${icon('arrow-right')}</a></li>`).join('')}</ul></section>` : ''}
        ${pager(topics, art.cat)}
        ${stuck()}
      </article>
    </div>`;
    showCurrent(main);
    return null;
  }

  // Home: search, popular answers, then topics as cards.
  setTitle('Help center');
  const pop = POPULAR.map((id) => all.find((x) => x.id === id)).filter(Boolean);
  main.innerHTML = `
  <div class="help-hero">
    <div class="wrap help-hero__inner">
      <div class="help-hero__text">
      <p class="kicker">Help center</p>
      <h1>How can we help?</h1>
      <div class="help-search">
        ${icon('search')}
        <label class="vh" for="help-q">Search help</label>
        <input id="help-q" name="help-q" type="search" placeholder="Search, for example: embed, private, file size" autocomplete="off">
      </div>
      <p class="help-popular"><span>Popular:</span>${pop.map((x) => `<a href="#/help/${x.id}">${x.q}</a>`).join('')}</p>
      </div>
      <div class="help-hero__books" aria-hidden="true">${['press', 'night-garden', 'kiln-clay'].map((b) => `<img src="images/books/${b}-1.webp" alt="" width="900" height="1200" decoding="async">`).join('')}</div>
    </div>
  </div>
  <div class="wrap content help-home">
    <section class="help-results" aria-live="polite" hidden>
      <h2 class="help-results__count"></h2>
      <ul></ul>
      <p class="help-none" hidden>Nothing matches that. Try a shorter word, or browse the topics below.</p>
    </section>
    <section class="help-topics" aria-labelledby="ht-title">
      <h2 id="ht-title" class="help-section-title">Browse by topic</h2>
      <ul class="help-cards">${topics.map((t, i) => `<li${i === 0 ? ' class="help-cards__lead"' : ''}><a class="help-card${i === 0 ? ' help-card--lead' : ''}" href="#/help/topic/${t.cat}">
        <span class="help-icon">${icon(t.icon)}</span>
        <span class="help-card__name">${i === 0 ? `New here? ${t.name}` : t.name}</span>
        <span class="help-card__blurb">${t.blurb}</span>${i === 0 ? `<span class="help-card__list">${all.filter((x) => x.cat === t.cat).map((x, n) => `<span><b>${n + 1}</b>${x.q}</span>`).join('')}</span>` : ''}
        <span class="help-card__count">${t.count} answers ${icon('arrow-right')}</span>
      </a></li>`).join('')}</ul>
    </section>
    ${stuck()}
  </div>`;
  const input = $('#help-q', main);
  const results = $('.help-results', main);
  const list = $('ul', results);
  input.addEventListener('input', () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    results.hidden = !words.length;
    $('.help-topics', main).hidden = words.length > 0;
    if (!words.length) return;
    const hits = all.filter((x) => words.every((w) => `${x.q} ${x.a} ${x.catName}`.toLowerCase().includes(w)));
    $('.help-results__count', results).textContent = `${hits.length} ${hits.length === 1 ? 'answer' : 'answers'} for “${input.value.trim()}”`;
    list.innerHTML = hits.map((x) => `<li><a class="help-result" href="#/help/${x.id}">
      <span class="help-result__cat">${esc(x.catName)}</span>
      <span class="help-result__q">${x.q}</span>
      <span class="help-result__a">${x.a.length > 150 ? `${x.a.slice(0, 150).replace(/\s+\S*$/, '')}…` : x.a}</span></a></li>`).join('');
    $('.help-none', results).hidden = hits.length > 0;
  });
  // Enter opens the best match; Escape clears the search and brings the topics back.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = $('.help-result', results); if (first && !results.hidden) { e.preventDefault(); location.hash = first.getAttribute('href'); } }
    if (e.key === 'Escape' && input.value) { input.value = ''; input.dispatchEvent(new Event('input')); }
  });
  return null;
}

// ------------------------------------------------------------------ legal pages
// Fill these in before taking live payments. Empty values fall back to the Help center.
export const LEGAL = {
  operator: 'Pagewright',   // the person or business that runs the site
  email: 'reupd.business@gmail.com', // public contact address
  region: 'the State of Georgia, USA', // governing law
  updated: 'December 22, 2026',
};
const contact = () => (LEGAL.email ? `<a href="mailto:${LEGAL.email}">${LEGAL.email}</a>` : 'the <a href="#/help">Help center</a>');

const LEGAL_PAGES = {
  terms: {
    title: 'Terms of service',
    lede: 'The rules for using Pagewright: publishing, reading, buying and selling.',
    body: () => [
      ['h', 'Who we are'],
      ['p', `Pagewright is a flipbook publishing site run by ${LEGAL.operator} ("we", "us"). By using the site or creating an account you agree to these terms. If you do not agree, please do not use Pagewright.`],
      ['h', 'Your account'],
      ['p', 'You need to be at least 13 to create an account, and at least 18 (or have a parent or guardian\'s permission) to buy or sell. Keep your password to yourself; you are responsible for what happens under your account. Tell us if you think someone else has used it.'],
      ['h', 'Your publications'],
      ['p', 'You keep every right to what you publish. You give us permission to store, process, display and deliver it, including page images, thumbnails and covers, in the ways your settings allow (public, unlisted, password-protected, private, embeds, downloads and sharing).'],
      ['p', 'This permission ends when you delete the publication, except for copies readers already downloaded and for publications that people have bought (see Selling).'],
      ['p', 'Only publish material you own or have permission to use.'],
      ['p', 'Do not publish anything illegal, hateful, sexually explicit involving minors, harassing, deceptive, or that infringes someone else\'s copyright, trademark or privacy. Do not link to scams, malware or other harmful websites; we may block such links.'],
      ['p', 'We may remove publications or comments that break these rules and suspend accounts that keep doing so. To report content, including copyright complaints, contact us at ' + contact() + ' with a link to it.'],
      ['h', 'Using the site'],
      ['p', 'Do not try to get around the paywall, other people\'s privacy settings or our limits, overload or attack the service, or scrape it in bulk. Reading, sharing links and embedding publications the way the site offers is welcome.'],
      ['h', 'Selling publications'],
      ['p', 'Publishers on the Pro and Team plans can sell a public publication for a one-time price, with some pages free to preview.'],
      ['p', 'Payments are processed by Stripe. Payment processing services for publishers on Pagewright are provided by Stripe and are subject to the <a href="https://stripe.com/connect-account/legal" rel="noopener">Stripe Connected Account Agreement</a>, which includes the <a href="https://stripe.com/legal" rel="noopener">Stripe Terms of Service</a> (together, the "Stripe Services Agreement"). By selling on Pagewright you agree to be bound by the Stripe Services Agreement, as Stripe may change it from time to time.'],
      ['p', 'As a condition of Pagewright enabling payment processing through Stripe, you agree to give us accurate and complete information about you and your business, and you authorize us to share it and transaction information related to your use of the payment processing services provided by Stripe.'],
      ['p', 'For each sale Pagewright keeps a fee of 5% of the price plus the card processing fee (about 2.9% + 30 cents); the rest goes to your Stripe account and is paid out on Stripe\'s schedule. We will tell you before these fees change.'],
      ['p', 'You are responsible for your publication\'s content, for describing it honestly, and for any taxes on your income from sales.'],
      ['p', 'Buyers keep what they paid for: once a publication has been bought, it cannot be deleted, made private or unpublished, and it stays readable to its buyers.'],
      ['p', 'If we have to remove a sold publication because it breaks these terms, buyers may be refunded, and the refund comes out of the publisher\'s share.'],
      ['h', 'Buying publications'],
      ['p', 'A purchase gives you a personal, non-transferable right to read the publication on Pagewright on any device where you sign in, for as long as the site operates. It does not transfer copyright and does not let you share or resell the publication. Refunds are covered by our <a href="#/refunds">Refund policy</a>.'],
      ['h', 'Plans'],
      ['p', 'Some features depend on your plan, as shown on the <a href="#/pricing">Pricing</a> page. If we change what a plan includes, we will give notice on the site first.'],
      ['h', 'Ending your account'],
      ['p', `You can delete your publications at any time. To close your account, open <a href="#/settings">Profile settings</a> and use Delete your Pagewright account, which removes your profile, publications, files, comments and collections.`],
      ['p', `It cannot be done while a plan subscription is running, or while people own publications you sold; settings explains what to do, and you can contact us at ${contact()} for anything else. Your sign-in is shared with other reupd services and stays.`],
      ['p', `We may suspend or close accounts that break these terms. Sections about payments, purchases already made, and limits of liability continue after an account closes.`],
      ['h', 'No guarantees'],
      ['p', 'Pagewright is provided "as is". We work to keep it running and your files safe, but we do not promise it will always be available or free of errors. Keep your own copies of what you publish.'],
      ['h', 'Limits of liability'],
      ['p', 'To the extent the law allows, we are not liable for indirect or consequential losses, lost profits or lost data, and our total liability for any claim is limited to the amount you paid us in the 12 months before it. Nothing here limits rights that the law says cannot be limited.'],
      ['h', 'Changes'],
      ['p', 'We may update these terms. If a change matters, we will say so on the site before it takes effect. Using Pagewright after that means you accept the new terms.'],
      ['h', 'Law and contact'],
      ['p', `${LEGAL.region ? `These terms are governed by the laws of ${LEGAL.region}.` : 'These terms are governed by the laws of the place where Pagewright\'s operator is based.'} Questions about these terms: ${contact()}.`],
    ],
  },
  privacy: {
    title: 'Privacy policy',
    lede: 'What Pagewright collects, why, and what you can do about it. Short version: as little as we can, and we never sell it.',
    body: () => [
      ['h', 'What we collect'],
      ['ul', [
        '<strong>Your account:</strong> your email address and password (stored scrambled; we cannot read it).',
        '<strong>Your profile:</strong> the handle, display name, bio and social links you choose to add.',
        '<strong>What you publish:</strong> your files, page images, the text and contents list of your PDFs, titles, descriptions, collections, page links and settings.',
        '<strong>Comments</strong> you post, with your handle.',
        '<strong>Purchases and sales:</strong> what was bought, when, the price, the fee and the Stripe payment reference. Your card details go straight to Stripe; we never see or store them.',
        '<strong>Reading statistics:</strong> for publishers, anonymous counts of which pages and links in a publication were opened and for how long. They are not linked to your account and contain no IP address.',
        '<strong>Tries at a publication password:</strong> how many were wrong, with a one-way code made from the network address, to stop guessing. We do not store the address itself. Codes older than a day are deleted at the next try, and all of them go with the publication or its password.',
        '<strong>Reports about links:</strong> the link, the reason you chose and the day, with a one-way code made from the network address so nobody can report the same link many times. We do not store the address itself. Reports older than 180 days are deleted when a new one arrives.',
        '<strong>Link checks:</strong> links to other websites with the result, and for people who are signed in, how many links their account had checked that day, but not which ones. Results are used for a day, or as long as Google allows, and the counts are deleted after about a week.',
        '<strong>Site analytics:</strong> page views counted by a cookieless analytics tool (Umami), without cookies and without storing IP addresses, to see which pages are used.',
      ]],
      ['h', 'What stays on your device'],
      ['p', 'Your browser keeps your sign-in and a few preferences (reading mode, sound, list or grid, accessibility settings) in local storage, a key for each password-protected publication you have opened, and, if you publish, the names of replaced files that are still to be deleted.'],
      ['p', 'Pagewright sets no advertising or tracking cookies.'],
      ['p', 'Publications can contain videos or embeds from other sites (such as YouTube); those load only when shown and are covered by those sites\' own policies.'],
      ['h', 'Why we use it'],
      ['p', 'To run your account, show your publications to the people you choose, process purchases and pay publishers, prevent abuse and fraud, give publishers their statistics, keep records the law requires, and improve the site.'],
      ['h', 'Who else handles it'],
      ['p', 'We do not sell your data or share it with advertisers. These services process it on our behalf:'],
      ['ul', [
        '<a href="https://supabase.com/privacy" rel="noopener">Supabase</a>: accounts, database and file storage.',
        '<a href="https://stripe.com/privacy" rel="noopener">Stripe</a>: payments, and identity checks and payouts for publishers who sell. Stripe receives a buyer\'s email address and payment details.',
        '<a href="https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement" rel="noopener">GitHub Pages</a>: delivers the website itself (and may log visits as any web host does).',
        '<a href="https://policies.google.com/privacy" rel="noopener">Google</a> Web Risk: a service that can tell us whether a link leads to a dangerous website. We send only the link, from our server, with nothing about the person who added or opened it.',
        'Umami, hosted on <a href="https://vercel.com/legal/privacy-policy" rel="noopener">Vercel</a>: the cookieless page view counts.',
      ]],
      ['p', 'Publishers see sales of their own publications (date, price, fee) but not buyers\' email addresses or card details. We may share information when the law requires it.'],
      ['h', 'How long we keep it'],
      ['p', 'Your account and publications are kept until you delete them or delete your account in Profile settings. Purchase and sale records are kept as long as tax and accounting rules require, even after an account closes. Anonymous reading statistics are kept so publishers can see their history.'],
      ['h', 'Your choices and rights'],
      ['p', `You can edit your profile and delete your publications and comments yourself. In <a href="#/settings">Profile settings</a> you can also download a copy of your data (Export my data) and delete your Pagewright account (Delete my account).`],
      ['p', `Deleting removes your Pagewright data; your sign-in is shared with other reupd services and stays. For anything else, such as correcting data or a request we cannot handle there, contact ${contact()}.`],
      ['p', `Depending on where you live (for example the EU, UK or California) you may have further rights, such as objecting to some uses; we will honour them.`],
      ['h', 'Children'],
      ['p', 'Pagewright is not meant for children under 13, and we do not knowingly collect their information.'],
      ['h', 'Changes and contact'],
      ['p', `If this policy changes in a way that matters, we will say so on the site. Questions: ${contact()}.`],
    ],
  },
  refunds: {
    title: 'Refund policy',
    lede: 'Every publication for sale shows free preview pages, so you can see what you are buying. If something goes wrong, we will put it right.',
    body: () => [
      ['h', 'When you get a refund'],
      ['ul', [
        'You paid but could not open the publication, and we could not fix it.',
        'You were charged more than once for the same publication.',
        'The publication is very different from its description or free preview (for example blank pages, the wrong file or missing pages).',
        'The publication was removed for breaking our terms.',
      ]],
      ['p', 'Ask within 14 days of buying. Because publications are digital and open right away, we do not refund simply for changing your mind after reading, unless the law where you live says otherwise.'],
      ['h', 'How to ask'],
      ['p', `Contact ${contact()} with the email address of your Pagewright account, the publication\'s title or link, and what went wrong. We answer within a few working days.`],
      ['h', 'What happens next'],
      ['p', 'Refunds go back to the card you paid with. Your bank usually shows it within 5 to 10 working days. A full refund also ends your access to the publication.'],
      ['h', 'For publishers'],
      ['p', 'Refunds come out of the sale: the publisher\'s share is reversed, and Pagewright\'s fee is returned to the buyer as well. A card dispute (chargeback) ends the buyer\'s access to the publication, and Stripe\'s dispute fee may be passed on to the publisher.'],
    ],
  },
  credits: {
    title: 'Image credits',
    lede: 'The people behind the pictures on this site.',
    body: () => [
      ['h', 'Site photos'],
      ['ul', [
        '<a href="https://unsplash.com/photos/top-view-of-opened-magazine-near-up-of-coffee-VFs2fZEVkXo" rel="noopener">Magazine and coffee</a> by <a href="https://unsplash.com/@freestocks" rel="noopener">freestocks</a>',
        '<a href="https://unsplash.com/photos/open-magazine-with-colorful-illustrations-on-table-acI9QaH9yZE" rel="noopener">Open magazine on a table</a> by <a href="https://unsplash.com/@esraafsar" rel="noopener">Esra Afşar</a>',
        '<a href="https://unsplash.com/photos/open-book-with-images-resting-on-a-chair-e2rq-DTNW-M" rel="noopener">Open book on a chair</a> by <a href="https://unsplash.com/@_katishna_" rel="noopener">Katya Azimova</a>',
      ]],
      ['h', 'Use case photos'],
      ['ul', [
        '<a href="https://unsplash.com/photos/bar-and-pie-charts-on-a-document-q21XvpB7uQU" rel="noopener">Cht Gsml</a>',
        '<a href="https://unsplash.com/photos/a-table-with-a-tablet-sitting-on-top-of-it-HbOFF6J4IUA" rel="noopener">Jakub Żerdzicki</a>',
        '<a href="https://unsplash.com/photos/speaker-addressing-a-large-audience-in-a-dimly-lit-hall-pzwF2j9aYxk" rel="noopener">AMONWAT DUMKRUT</a>',
        '<a href="https://unsplash.com/photos/a-group-of-men-sitting-at-a-table-with-laptops-O5XSoGuKrXw" rel="noopener">Jeremy</a>',
        '<a href="https://unsplash.com/photos/black-and-silver-slr-camera-on-table-duQ1ulzTJbM" rel="noopener">Chris Lawton</a>',
        '<a href="https://unsplash.com/photos/opened-wedding-book-KueEPH3KJVU" rel="noopener">Mockaroon</a>',
      ]],
      ['h', 'Sample publications'],
      ['p', 'Kiln &amp; Clay on the home page: Taylor Heery, khloe arledge, Suzanne Boureau, Vladimir Gladkov, Raymond Petrik, Ionela Mat, Katja Vogt, Nigel Hoare and Pew Nguyen.'],
      ['p', 'Night Garden is illustrated with AI-made images. The other samples name their photographers on their own page.'],
      ['p', 'All photos come from <a href="https://unsplash.com" rel="noopener">Unsplash</a>.'],
    ],
  },
};

export function legal(main, which) {
  const page = LEGAL_PAGES[which];
  if (!page) { location.hash = '#/'; return null; }
  setTitle(page.title);
  const block = ([k, t]) => (k === 'ul' ? `<ul>${t.map((li) => `<li>${li}</li>`).join('')}</ul>` : `<p>${t}</p>`);
  const parts = []; // one part per heading, for the list beside the text
  for (const b of page.body()) { if (b[0] === 'h') parts.push({ title: b[1], body: [] }); else parts[parts.length - 1].body.push(b); }
  main.innerHTML = `
  <div class="wrap content">
    <article class="article legal">
      <p class="kicker">${which === 'credits' ? 'Thank you' : 'Legal'}</p>
      <h1>${page.title}</h1>
      <p class="legal__lede">${page.lede}</p>
      ${which === 'credits' ? '' : `<p class="meta">Last updated ${LEGAL.updated}</p>`}
      <details class="legal-nav" ${matchMedia('(min-width: 961px)').matches ? 'open' : ''}>
        <summary>On this page</summary>
        <ul>${parts.map((x, i) => `<li><a href="#/${which}" data-part="${i}">${x.title}</a></li>`).join('')}</ul>
      </details>
      ${parts.map((x, i) => `<section aria-labelledby="part-${i}"><h2 id="part-${i}" tabindex="-1">${x.title}</h2>${x.body.map(block).join('')}</section>`).join('')}
      <nav class="article__more" aria-label="More pages"><p class="kicker">Also read</p>
        <ul>${Object.entries(LEGAL_PAGES).filter(([k]) => k !== which).map(([k, p]) => `<li><a href="#/${k}">${p.title}</a></li>`).join('')}</ul></nav>
    </article>
  </div>`;
  // The address stays on the page's own route, so a jump scrolls and moves the focus itself.
  $('.legal-nav', main).addEventListener('click', (e) => {
    const a = e.target.closest('[data-part]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    const h = $(`#part-${a.dataset.part}`, main);
    h.focus({ preventScroll: true });
    h.scrollIntoView();
  });
  return null;
}
