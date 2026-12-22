# Pagewright

Pagewright is a static flipbook publisher. It turns PDFs, photos and videos into page-turning publications you can read, share and embed. There is no build step: plain HTML, CSS and ES modules, deployable to GitHub Pages.

It runs in one of two modes, set in `js/config.js`:

- **Local-only mode** (the default, with the config empty): publications are prepared and stored in the visitor's browser (IndexedDB). A small notice on the Publish page says so.
- **Cloud mode** (Supabase URL and publishable/anon key filled in): sign-in by email magic link, publications stored in Supabase, and share and embed links that work for everyone. Reading is public. Each user edits and deletes only their own publications and has a publisher profile. See **[SETUP-SUPABASE.md](SETUP-SUPABASE.md)**. Pagewright keeps everything in its own `pagewright` schema and `pagewright-media` bucket, so it can share a Supabase project with another app.

## Features

- **Home**: photo-led hero, a shelf of featured publications, a "how it works" section.
- **Explore** (`#/explore`): published cloud publications (newest first), local uploads and the bundled samples, with search over titles and descriptions, and category chips.
- **Publish** (`#/upload`, sign-in required in cloud mode): add several files at once, of mixed types: PDF, JPEG, PNG, WebP, GIF, AVIF, MP4, WebM and MOV. HEIC photos get a "convert to JPEG first" message. In the browser, each PDF page becomes a WebP image (2000px long edge, quality 0.85) with a 360px thumbnail. Photos are resized to the same limits; small GIFs are kept as they are so they still animate. Videos are uploaded unchanged, with a poster frame and the duration read in the browser. The original of every page is kept too: each photo file as uploaded (with its size), and each source PDF once, with every page pointing at its page in it. Files above `MAX_FILE_BYTES` keep only the 2000px copy, and the upload list says so. Reorder pages by dragging, or with the up and down buttons (keyboard accessible). A single video can be published as a **standalone video** or as a one-page flipbook. Uploads show progress for each page and overall. In cloud mode the row is created as a draft, the files are uploaded, then it is marked published. If anything fails, the uploaded files and the draft are removed. Files can be up to 50 MB on Free, 100 MB on Starter and 250 MB on Pro and Team (`PLAN_FILE_MB` in `js/config.js`, enforced by `0024_bigger_files.sql`). An upload carries on after a dropped connection.
- **Publication page** (`#/doc/:id`): cover, title, publisher (linking to their profile in cloud mode), date, page count, views, description, Read or Watch, Download (if allowed; owners always can): a dialog that builds a PDF of the book in the browser with pdf-lib, in a **vertical** layout (one page per sheet) or a **horizontal** one (facing pages side by side, the cover alone first). PDF-derived pages are embedded as vector pages from the source PDF, photos at their original resolution, and video pages as their poster with a "Video: watch online" link. The original PDF or video file is offered there too, Edit and Delete for the owner, and a share panel with a copy link, iframe embed code and X / Facebook / LinkedIn / email links. Cloud views are counted in the database, once per browser session per publication.
- **Accounts** (cloud mode): `#/signin` (email magic link), `#/me` (your publications: edit the title, description, category and toggles, or delete), `#/settings` (display name, unique username with a live availability check, short bio, sign out). A username is chosen when creating an account, `#/u/:handle` (a publisher's profile and publications). The header shows **Sign in**, or your initial with a menu.
- **Reader** (`#/read/:id`, optionally `#/read/:id/:page`): page turns with a realistic curl (StPageFlip). The cover is shown alone, then two-page spreads on wide screens and single pages on narrow ones. You can turn pages by dragging a corner, clicking a page, swiping, or with the keyboard (Left/Right, PageUp/PageDown, Home, End, +/-, 0, Esc). The toolbar has a page counter, a slider to jump to any page, a page overview grid, zoom with drag-to-pan, full screen, share, download, a table of contents taken from the PDF outline, an optional page-turn sound made with WebAudio, and a **reading mode** toggle: the page-flip book or a vertical scrolling column (lazy-loaded; the counter and slider follow the scroll; remembered per browser). **Deep zoom**: above 150% the visible pages switch to their full-resolution originals (rendered from the source PDF up to a 4096px long edge) and are released when you zoom out or move on. Pages render lazily at a resolution that matches devicePixelRatio and zoom. Bitmaps far from the current spread are released, so long PDFs stay light.
- **Link pages (social posts)**: on the Publish page, **Add a link** turns a YouTube or Vimeo video, an Instagram post or reel, a TikTok video, an X post, a Spotify track, album, playlist, episode or show, or a SoundCloud track into a page that you can reorder like any other. Links are checked against a strict allowlist (`js/embeds.js`): only exact provider hosts and post-shaped paths, https only, ids checked with tight patterns. The player address is always built from the parsed id (for example `youtube-nocookie.com/embed/ID`), never taken from the pasted text. Short links (vm.tiktok.com, t.co, on.soundcloud.com, spotify.link) get a "open the link and copy the full address" message. In the reader (both modes) a link page shows a card with the provider, the URL, a "may set cookies" note and a **Load** button (YouTube shows its thumbnail). Only then is a sandboxed iframe created; a checkbox loads that provider automatically for the rest of the session. Presses on the player never turn the page, and the player is removed when the page turns away or scrolls far off. In downloaded PDFs a link page becomes a card with the provider, the URL, the YouTube thumbnail when it can be fetched, and a clickable link.
- **Publisher social links** (cloud mode): Instagram, TikTok, YouTube, X, Facebook, LinkedIn, Threads and a website, set in `#/settings` as a handle (`@name`) or a profile URL, validated inline and stored as canonical https links (each network only accepts its own hosts; the website must be https). Shown as labelled icon links on the profile page and under the publisher line of each publication, opening in a new tab with `rel="me noopener noreferrer nofollow ugc"`. Needs `supabase/migrations/0003_socials.sql`.
- **Comments** (cloud mode): readers who are signed in can comment under any publication, optionally tagging a page number that links into the reader. Authors can delete their own comments; publishers can remove any comment on their publications and switch comments off. Plain text only, up to 1000 characters, rate limited in the database. Needs `supabase/migrations/0004_comments.sql`.
- **Pinned comments** (cloud mode): in the reader, **Pin a comment** lets a signed-in reader click a spot on an image page and leave a comment there. Pins show as small markers that turn with the page, follow zoom and work in vertical mode; the comment list links straight to each pin. Needs `supabase/migrations/0005_comment_pins.sql`.
- **Media pages**: flipbook pages can be images or videos. A video page shows its poster with a play button and plays inline with controls. It pauses when the page turns away. Presses on the video never start a page turn. The video source loads only when the page is near the one you are on.
- **Standalone videos** (kind `video`): `#/read/:id` and `#/embed/:id` show a clean player in the same chrome.
- **Replace the PDF** (cloud mode, Starter and up, `js/replacepdf.js`): on `#/edit/:id`, a new version of the PDF takes the place of the old pages. The address stays, and links drawn by hand follow their page.
- **Source PDFs** (`js/bookpdf.js`): a PDF is stored only while every one of its pages is in the book. When a page is removed or replaced, the PDF is deleted, because readers could still download that page from it. The page images stay.
- **Embed** (`#/embed/:id`): the reader with minimal chrome, for iframes.
- Works at phone and desktop widths. It uses semantic landmarks, visible focus styles and labelled icon buttons. With `prefers-reduced-motion`, page turns are faster and other animations are switched off.

**Note:** in local-only mode, uploads stay in the browser that made them. To share with everyone, connect Supabase (see SETUP-SUPABASE.md) or add a PDF to `samples/` (see below). Publications uploaded before the media update (single PDFs) still open with PDF.js.

## Run locally

Modules and the PDF worker need a web server (opening `index.html` as a file will not work):

```sh
npx serve .
# or
python -m http.server 8000
```

Then open http://localhost:3000 (serve) or http://localhost:8000.

## Deploy to GitHub Pages

1. Push this folder to a repository (the site can live at the root or in `/docs`).
2. Settings > Pages > Deploy from a branch, then pick the branch and folder.
3. The site works under a subpath such as `https://user.github.io/repo/` because every URL is relative. `.nojekyll` stops Jekyll from processing the files.
4. **Before every push that changes `js/` or `css/`, run `node tools/stamp.mjs`.** It gives each script and the stylesheet an address that changes with its contents (an import map in `index.html`), so browsers never mix cached old files with new ones. `node tools/stamp.mjs --check` tells you if the stamps are stale.
5. **Before every push, run `node tools/share-pages.mjs`.** It reads the public books from Supabase (as an anonymous visitor would) and writes `p/<id>/index.html` for each, with that book's cover, title and description as link-preview tags, so a shared link on Facebook, X, Slack, iMessage or LinkedIn shows the book. People who open the page go straight to the book. Only public books get a page: unlisted and private books are never read into the repo, and pages for books that are no longer public are deleted. Books published after your last push still open from their share link, with the generic preview until you run it again.

## Adding public publications

The sample PDFs in `samples/` and `samples/index.json` are what visitors see. To add your own:

1. Copy `my.pdf` into `samples/` and add a cover JPEG (for example, export page 1 at about 600px wide).
2. Add an entry to `samples/index.json` with `id`, `file`, `cover`, `title`, `publisher`, `category`, `date`, `description`, `pages`, `allowDownload` and `allowShare`.

## Rebuilding the samples (optional)

The three sample publications (a travel magazine, a recipe zine and a pottery catalogue) are original. They are generated by `tools/build-samples.mjs` with pdf-lib, using Unsplash photos listed in `tools/photos.json`.

```sh
cd tools
npm install
node fetch-photos.mjs     # downloads photos into images/ and images/samples/
node build-samples.mjs    # writes samples/*.pdf and samples/index.json
node check-samples.mjs    # parses each PDF with pdf.js, checks page counts, renders covers
```

## Project layout

```
index.html        app shell (header, main, footer with credits)
css/styles.css    all styles
js/config.js      Supabase URL / publishable key (empty = local-only), schema, bucket, file limits
js/app.js         hash router and header account menu
js/views.js       home, explore, upload, publication page, sign-in, my publications, settings, profiles
js/reader.js      flipbook reader (page-flip; PDF or image/video pages, lazy loading, zoom, panels)
js/player.js      standalone video player view
js/media.js       in-browser processing: PDF/image to WebP, video poster and duration
js/embeds.js      link pages: allowlist parser for social post URLs, player URLs, provider glyphs
js/socials.js     publisher social links: handle/URL normalisation per network and the link row
js/data.js        mode switch: one data API over store.js and cloud.js
js/cloud.js       Supabase data layer (auth, profiles, publications, uploads with progress)
js/bigupload.js   uploads that carry on after a dropped connection (large files go up in pieces)
js/pdf.js         pdf.js loader and render helpers
js/store.js       samples manifest + IndexedDB storage + view counts
js/share.js       share panel and dialog
js/download.js    download dialog and in-browser PDF builder (pdf-lib, loaded on demand)
js/sound.js       WebAudio page-turn sound
vendor/           page-flip 2.0.7, pdfjs-dist 6.5.438 (legacy build), supabase-js 2.120.0 (UMD), pdf-lib 1.17.1 with licences
supabase/         migrations/0001_init.sql (schema, RLS, storage), 0002_originals.sql (page originals), 0003_socials.sql (link pages, profile social links), 0004_comments.sql (comments), 0005_comment_pins.sql (pinned comments), 0006_visibility.sql (public, unlisted and private publications), 0007_plans.sql, 0008_stats.sql (reader statistics), 0009_collections.sql, 0010_page_links.sql, 0011_sales.sql (selling publications with Stripe), 0012 to 0018 (billing, limits, branding, account deletion, teams), 0019_page_text.sql (text and contents of PDF pages), 0020_book_passwords.sql (password-protected publications), 0021_link_clicks.sql (link clicks in statistics), 0022_paid_features.sql (selling needs Pro, uploaded video needs Starter), 0023_link_safety.sql, 0024_bigger_files.sql, 0025_free_book_limit.sql (Free holds 5 publications) and rollback.sql
samples/          bundled sample PDFs, covers and manifest
images/           site and sample photography
tools/            offline scripts used to build the samples
```

## Credits and licences

- [StPageFlip / page-flip](https://github.com/Nodlik/StPageFlip) 2.0.7, MIT. See `vendor/page-flip/LICENSE`.
- [PDF.js / pdfjs-dist](https://github.com/mozilla/pdf.js) 6.5.438, Apache 2.0. See `vendor/pdfjs/LICENSE`. Bundled fonts and decoders carry their own `LICENSE_*` files.
- [supabase-js](https://github.com/supabase/supabase-js) 2.120.0, MIT. See `vendor/supabase/LICENSE`. It is loaded only in cloud mode.
- [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1, MIT. See `vendor/pdf-lib/LICENSE`. It is loaded only when a PDF is downloaded.
- Fonts: Fraunces and Inter, loaded from Google Fonts (SIL Open Font License).
- Photography from [Unsplash](https://unsplash.com) under the Unsplash License:
  - Site: freestocks, Esra Afşar, Katya Azimova.
  - Saltwater Towns: Hugh Whyte, Luan Hobold, Wietse Jongsma, Susan Flynn, Benjamin Price, Mark Timberlake, Arvid Høidahl, moreau tokyo.
  - Weeknight Table: Kevin McCutcheon, Jason Briscoe, Katie Smith, Alyson McPhee, Gaelle Marcel, Jimmy Dean, Soroush Karimi.
  - Low Tide Pottery: Mediamodifier, Aleksandra Dementeva, Samantha Ram, Adam Rasheed, Nong, Shuang Yin, Sebastian Schuster.

  - Use cases and Kiln & Clay: see the Image credits page (`#/credits`, in `js/content.js`).

  Links to each photo are in `tools/photos.json`, on the Image credits page and on each publication page.
- All sample text, publishers and businesses are fictional and original to this project.

## Testing database changes

`tools/dbtest.mjs` runs every migration in `supabase/migrations` (0001 up to the latest) on a real Postgres in memory ([PGlite](https://pglite.dev), no network, no Supabase project) and then plays scenarios as different users: Row Level Security, the Team functions, storage policies, account deletion and a regression run for users without a team. It prints PASS or FAIL per scenario and exits 1 on any failure.

```
cd tools
npm i
node dbtest.mjs
```

Run it after changing any migration, and add a scenario for each new rule. It stands in for what Supabase provides (the `anon`, `authenticated` and `service_role` roles, `auth.users` with `auth.uid()` and `auth.jwt()` read from `request.jwt.claims`, and `storage.buckets` / `storage.objects` with `storage.foldername()`). It cannot model PostgREST (column privileges are checked by running SQL as the role instead), the real storage API, sign-in and email confirmation, or Stripe and the edge functions, so a green run does not replace a trial on a test project.
