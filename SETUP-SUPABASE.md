# Connecting Pagewright to Supabase

Without Supabase, Pagewright runs in **local-only mode**. Publications are saved in the visitor's own browser, so a share link only works on the device that made it. Connecting a Supabase project switches on **cloud mode**:

- People sign in with a link sent to their email. There are no passwords.
- Published flipbooks and videos can be read by anyone, through share links and embeds.
- Each person can edit and delete only their own publications.

Pagewright is built to share a Supabase project with another app. Everything it creates has its own name:

- a database schema called `pagewright`
- a storage bucket called `pagewright-media`
- four storage policies whose names start with `pagewright_`

It does not touch the `public` schema, `auth` tables, other buckets or your other app's migrations. `supabase/rollback.sql` removes all of it again.

You need about 15 minutes. No programming is needed. You will copy and paste.

---

## 1. Choose or create a project

- **Already have a project for another app?** Use it. Open it at [supabase.com/dashboard](https://supabase.com/dashboard).
- **Starting fresh?** Sign in at [supabase.com](https://supabase.com) and choose **New project**. Pick any name and region, save the database password somewhere safe, and wait about two minutes for it to start. The free plan is enough.

## 2. Run the database setup (SQL Editor)

1. In the left sidebar, open **SQL Editor** and choose **New query**.
2. On your computer, open `supabase/migrations/0001_init.sql` from this project in a text editor such as Notepad. Select everything and copy it.
3. Paste it into the SQL Editor and click **Run**.
4. You should see "Success. No rows returned". Running it again does no harm.

> **Use the SQL Editor, not `supabase db push`, if the project is shared.** `db push` compares the project's migration history with the `supabase/migrations` folder on your computer. Your other app has its own history, so the push could fail, or it could try to change things that belong to that app. If Pagewright has a project to itself, `npx supabase login`, `npx supabase link --project-ref <your-ref>` and `npx supabase db push` also work.

## 3. Expose the `pagewright` schema to the API

The website reads Pagewright's tables through Supabase's Data API, which only serves schemas you list.

1. Open **Project Settings > API** (it may be called **Data API**).
2. Under **Exposed schemas**, *add* `pagewright`. Keep the schemas already listed, for example `public` and `graphql_public`, because your other app may need them.
3. Click **Save**.

If you skip this step, the site shows the samples and nothing else, and the browser console says the schema is not exposed.

## 4. Allow the sign-in links to return to Pagewright

Auth settings and email templates are shared with your other app, so only **add** to them.

1. Open **Authentication > URL Configuration**.
2. **Do not change the Site URL.** Your other app relies on it.
3. Under **Redirect URLs**, click **Add URL** and add both of these:
   - `https://corey-rp.github.io/pagewright/`
   - `http://localhost:5173` (for testing on your own computer)
4. Save.

Pagewright tells Supabase exactly where to send people back to after they click the email link, using the page they signed in from. That is why the Site URL can stay as it is. Sign-in links use Supabase's default template ("Magic Link"). If your other app has customised that template, Pagewright's emails will use the customised version. The link in it still works, as long as the template keeps `{{ .ConfirmationURL }}`.

The link must be opened **in the same browser** where the person asked for it. Pagewright uses the secure PKCE sign-in method, which checks this.

## 5. Copy the project address and public key into Pagewright

1. Open **Project Settings > API** (or **API Keys**).
2. Copy the **Project URL**. It looks like `https://abcdefghijkl.supabase.co`.
3. Copy the **publishable** key, which starts with `sb_publishable_`. On older projects, copy the **anon public** key instead.
   **Never** use the `service_role` or **secret** key. It bypasses every security rule, and Pagewright does not need it.
4. Open `js/config.js` and fill in the two values:

   ```js
   export const SUPABASE_URL = 'https://abcdefghijkl.supabase.co';
   export const SUPABASE_ANON_KEY = 'sb_publishable_...';
   ```

   Leave `SUPABASE_SCHEMA = 'pagewright'` and `SUPABASE_BUCKET = 'pagewright-media'` as they are.
5. Commit and push. GitHub Pages republishes the site in a minute or two.

It is safe for the publishable key to be visible in the website's code. The database rules created in step 2 decide what it can do.

## 6. Test it

1. Open https://corey-rp.github.io/pagewright/ and choose **Sign in** (top right).
2. Enter your email, open the link you receive **in the same browser**, and you are signed back in. Your initial appears in the header.
3. Choose **Publish**, add a PDF, a few photos or a short video, and publish.
4. Open the share link in a private window. It should open without signing in.

## Updating an existing install: run 0002_originals.sql

If you set Pagewright up before full-resolution originals were added, open the SQL Editor, paste the contents of `supabase/migrations/0002_originals.sql` and run it once. It only adds four nullable columns to `pagewright.pages` (`original_path`, `original_page`, `original_width`, `original_height`), is safe to run again, and changes nothing outside the `pagewright` schema. No new grants or bucket changes are needed: `pages` already has table-level insert and update for signed-in users, and the `pagewright-media` bucket already accepts JPEG, PNG, WebP, GIF, AVIF and PDF.

Until you run it, the site keeps working: new uploads are published without originals (the reader and PDF downloads use the 2000px page images), and a warning appears in the browser console.

## Updating an existing install: run 0003_socials.sql

To add social posts as pages and social links on profiles, open the SQL Editor, paste the contents of `supabase/migrations/0003_socials.sql` and run it once (after 0002). It is safe to run again and changes nothing outside the `pagewright` schema:

- `pagewright.pages`: adds `embed_provider`, `embed_id` and `embed_url`, allows the page type `embed` (the old type check is looked up and replaced by one named `pages_type_check`), and lets `path` be empty for embed pages only (`pages_path_check`). Embed pages store no files, so the bucket is unchanged.
- `pagewright.profiles`: adds `socials` (a JSON object, under 4 KB, default `{}`) and grants signed-in users `update (socials)` next to the existing column grants. Row Level Security is unchanged, so people can only edit their own links and anyone can read them.

Until you run it, everything else keeps working: profiles show no social links, and publishing a book that contains a link page stops with a message that names this file.

## Updating an existing install: run 0004_comments.sql

To let readers comment on publications, paste the contents of `supabase/migrations/0004_comments.sql` into the SQL Editor and run it once (after 0003). It is safe to run again and changes nothing outside the `pagewright` schema:

- `pagewright.publications`: adds `allow_comments` (on by default), which the owner can switch off on the publication page.
- `pagewright.comments`: a new table (up to 1000 characters per comment, optional page number). Anyone can read comments on published publications; signed-in users can comment where comments are on; a comment can be deleted by its author or by the publication's owner; comments cannot be edited. A trigger limits each person to 5 comments a minute and 200 a day.

Until you run it, the comments section is simply not shown.

## Updating an existing install: run 0005_comment_pins.sql

To let readers pin a comment to a spot on a page, paste the contents of `supabase/migrations/0005_comment_pins.sql` into the SQL Editor and run it once (after 0004). It is safe to run again and changes nothing outside the `pagewright` schema:

- `pagewright.comments`: adds `x` and `y` (the spot on the page image, from 0 to 1), a check that both are empty or both are set together with a page number, and lets signed-in users write them when they post. Who can read, post and delete comments is unchanged.

Until you run it, comments keep working without pins: the reader hides its pin buttons and a note appears in the browser console.

## Updating an existing install: run 0006_visibility.sql

To let publishers choose **Public**, **Unlisted** or **Private**, paste the contents of `supabase/migrations/0006_visibility.sql` into the SQL Editor and run it once (after 0005). It is safe to run again. It adds:

- `pagewright.profiles.plan`: `free` (the default), `pro` or `team`. Users cannot change it themselves; you change it with SQL, for example `update pagewright.profiles set plan = 'pro' where handle = 'someone';`. The migration sets the `corey_rp` account to `pro`: change that line first if your username is different.
- `pagewright.publications.visibility`: `public` (the default, so nothing changes for existing books), `unlisted` or `private`. A trigger allows unlisted and private only on the Pro and Team plans; making a book public again is always allowed.
- New read rules. Public books work as before. Unlisted books are left out of the shelf, search and profiles, and can only be read by someone who asks for that one book (a shared link or an embed). Private books can only be read by their owner, signed in. Comments follow the same rules, and views of private books are not counted.
- A new storage bucket, **pagewright-private**, which is not public, with four policies named `pagewright_private_owner_*` that let each user read and write only their own folder. Files of private books move there and are shown to the owner through links that expire after six hours.

Until you run it, the site keeps working and every book is public; choosing Unlisted or Private shows a message pointing here.

If you ever run 0001_init.sql again after 0006, run 0006 again too: 0001 makes every profile column readable, and 0006 is what hides `plan`.

Files uploaded before this update were sent with a one-year browser cache. Making one of those books private locks the files, but copies already cached by readers' browsers or the CDN can last until that expires.

## Updating an existing install: run 0007 to 0010

Run each file once, in order, after 0006. Each is safe to run again and changes nothing outside the `pagewright` schema.

- **0007_plans.sql**: adds the Starter plan. Plans are now `free`, `starter`, `pro` and `team`. Unlisted publications need Starter or above; private ones need Pro or Team.
- **0008_stats.sql**: reader statistics. A new `reading_sessions` table records, for each visit to the reader, the pages shown, the time spent and whether it was an embed. Nothing personal is stored. Nobody can read the table directly: the reader writes through `record_reading()`, and publishers read totals for their own publications through `get_stats()`, limited by plan (Free: none; Starter: 30 days; Pro and Team: all time, every page, where readers stop). Private publications and the publisher's own visits are not recorded.
- **0009_collections.sql**: collections, the shelves on a publisher's profile. Anyone can see collections; a collection only ever shows publications the visitor may see anyway. Free accounts can have up to 3.
- **0010_page_links.sql**: clickable areas on image pages. A trigger checks every area: a box inside the page, and either a page number or a web address starting with `https://`, `http://` or `mailto:`. Adding or changing links needs Starter or above.

Until each is run, the site keeps working: the matching dashboard page explains which update it needs.

## Selling publications (0011 and Stripe, test mode first)

Publishers can sell a publication: readers see a few pages free, then pay once with a card through Stripe Checkout and read the rest on any device. Each publisher is paid into their own Stripe account (Stripe Connect, Express). Pagewright keeps a 5% fee. Nothing here uses the Supabase service role key: the Stripe functions prove themselves with a random value stored in the database.

Do these steps in order. Everything below uses Stripe **test mode**, so no real money moves.

1. **Database.** In the SQL Editor of the Pagewright project, run `supabase/migrations/0011_sales.sql`. Then run this and copy the result (keep it private):

   ```sql
   select value from pagewright.app_secrets where name = 'functions';
   ```

2. **Stripe account.** Create a free account at stripe.com and stay in **Test mode** (the switch at the top of the Stripe dashboard). Under Connect, choose to get started with Connect (platform or marketplace, Express accounts). Under Developers > API keys, copy the **Secret key** that starts with `sk_test_`. Never paste it into the website code or a chat.

3. **Edge Functions.** In Supabase, open Edge Functions and deploy three functions, pasting the code from `supabase/functions`:
   - `pw-connect` with "Verify JWT" on
   - `pw-checkout` with "Verify JWT" on
   - `pw-stripe-webhook` with "Verify JWT" **off** (Stripe signs its own requests)

4. **Function secrets.** Under Edge Functions > Secrets, add:
   - `STRIPE_SECRET_KEY`: the `sk_test_` key
   - `PW_FUNCTIONS_SECRET`: the value from step 1

5. **Stripe webhooks.** In Stripe, Developers > Webhooks, add two endpoints, both with the URL `https://<your-project>.supabase.co/functions/v1/pw-stripe-webhook`:
   - one for events **on your account**: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`, `charge.dispute.created`
   - one for events **on connected accounts**: `account.updated`

   Copy each endpoint's signing secret (`whsec_...`) into the function secrets as `STRIPE_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET`.

6. **Try it.** Open Dashboard > Sales on the site, choose Connect Stripe and fill in Stripe's test onboarding (it offers test data). Set a price on a public publication. Then, signed in as a different account, open it, read the free pages and buy it with card `4242 4242 4242 4242`, any future date and any CVC.

Optional secrets: `PW_SITE_URLS` (comma-separated site addresses allowed to start payments; defaults to the GitHub Pages site and `http://localhost:5188/`), `PW_FEE_PERCENT` (Pagewright's share, default 5), `PW_CARD_FEE_PERCENT` and `PW_CARD_FEE_FIXED` (default 2.9 and 30 cents). With this kind of payment Stripe charges its card fee to Pagewright, so the fee taken from each sale is your share plus the card fee; match these two to your Stripe pricing.

**Refunds.** Refund from the payment in your Stripe dashboard and choose to also reverse the transfer (and refund the application fee), so the money comes back from the publisher, not from you. A full refund, or a card dispute, takes the reader's access back (also if you later win the dispute).

**Going live later.** Switch Stripe to live mode, repeat steps 2, 4 and 5 with the live keys and new webhook endpoints, add the secret `PW_LIVE` with the value `yes` (without it the functions refuse live keys), and switch the database to live:

```sql
insert into pagewright.app_secrets (name, value) values ('live', 'yes')
on conflict (name) do update set value = 'yes';
```

Test purchases and test payout accounts are kept apart from live ones: after the switch they unlock nothing, and every publisher connects Stripe again with their real details. Both switches (`PW_LIVE` and the database setting) must be on; if only one is, payments stay off. Then clear the test purchases, which would otherwise stop those books from ever being deleted:

```sql
delete from pagewright.purchases where not livemode;
```

How access works: a book for sale is public, and its files live in the locked bucket. Anyone can open its cover and its free pages; the owner and buyers can open everything. A full refund in Stripe takes access back.

## Plan billing (0013, Starter and Pro subscriptions)

Readers and publishers can now buy the Starter and Pro plans on the Pricing page, monthly or yearly, paid by card through Stripe Checkout. The Stripe webhook switches `profiles.plan` on and off; nobody can set their own plan from the browser. Team stays "Contact us" (email). This needs the sales setup above (`app_secrets`, `PW_FUNCTIONS_SECRET`, `STRIPE_SECRET_KEY`, `PW_LIVE`, the webhook endpoint and its `STRIPE_WEBHOOK_SECRET`) to be done already. No products or prices are needed in the Stripe dashboard: the prices are in `supabase/functions/pw-billing/index.ts` (Starter $9 a month or $97.20 a year, Pro $20 a month or $216 a year) and must match the Pricing page in `js/views.js`.

Do these steps in order:

1. **Database.** In the SQL Editor, run `supabase/migrations/0013_billing.sql`. It is safe to run again. It adds the `subscriptions` table and the billing functions, and changes nothing outside the `pagewright` schema.

2. **Restricted key permissions.** In Stripe, Developers > API keys, open the restricted key that is stored as `STRIPE_SECRET_KEY` and make sure it has at least these permissions (Write includes Read):
   - Checkout Sessions: **Write**
   - Customers: **Write**
   - Subscriptions: **Write** (Read is enough to start plans, but moving between Starter and Pro cancels the old subscription, which needs Write)
   - Customer portal / Billing Portal Sessions: **Write**
   - The permissions you already gave for selling (Connect, Accounts, Transfers, Payment Intents, Charges and Refunds) stay as they are.

   If a subscription change fails with a permissions message in the function logs, the log names the missing permission: add it (for example Invoices: Write) and try again. Changing a restricted key's permissions keeps its value, so the Supabase secret does not change.

3. **Deploy the functions.** In Supabase, Edge Functions:
   - deploy `pw-billing` (new) with "Verify JWT" **on**, pasting `supabase/functions/pw-billing/index.ts`
   - redeploy `pw-stripe-webhook` with "Verify JWT" **off**, pasting the new `supabase/functions/pw-stripe-webhook/index.ts`
   No new secrets are needed: both use the ones from the sales setup.

4. **Webhook events.** In Stripe, Developers > Webhooks, open the endpoint for events **on your account** (the one that points to `pw-stripe-webhook` and has `STRIPE_WEBHOOK_SECRET`) and add these events. Keep the ones already there (`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`, `charge.dispute.created`):
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`

   Make sure you do this on the **live** endpoint (and on the test one if you test).

5. **Customer portal.** In Stripe, Settings > Billing > Customer portal (in live mode: https://dashboard.stripe.com/settings/billing/portal), activate it and turn on: update payment methods, view invoice history, and cancel subscriptions (choose "at end of billing period"). Leave "update subscription / switch plan" **off**, and keep it off: the plan an account gets is worked out from the price charged, and a portal switch to some other price would not be honoured. Plan changes are done from the Pricing page. Save. Until the portal is saved in live mode, Manage billing shows an error.

6. **Try it.** Signed in as a free account, open Pricing, choose Starter or Pro and pay. You are sent back to Dashboard > Plan, which shows "Payment received" and switches to the new plan within a few seconds. Check the Plan page shows the renewal date, and that Manage billing opens Stripe's billing page. To test without real money, use a Stripe test key with `PW_LIVE` unset and the `live` row absent from `app_secrets`, and card `4242 4242 4242 4242`. In live mode a real card is charged, so cancel your own test subscription afterwards in the portal (or refund it in the Stripe dashboard).

How plans change: `active` and `trialing` switch the plan on. `past_due` leaves it as it is while Stripe retries the card. `canceled`, `unpaid` and `incomplete_expired` move the account back to Free. Cancelling in the portal keeps the plan until the end of the paid period. The owner account `37e65ac4-2457-4846-8371-1ea898b389af` always stays on Pro. A plan you set by hand in SQL (for example Team) is left alone until that account has a subscription of its own that ends.

Moving between Starter and Pro: the buyer pays for the new plan in Checkout and the webhook then ends the old subscription at once, crediting the unused time to the customer's Stripe balance for the next invoice (it is not refunded to the card; refund from the Stripe dashboard if you prefer). To end a plan completely, cancel it in the portal.

Test-mode and live-mode subscriptions are kept apart like sales are: only the mode the site is in (the `live` row in `app_secrets`) ever changes a plan.

## Branding for Pro and Team (0015)

Run `supabase/migrations/0015_branding.sql` in the SQL Editor. It is safe to run again. It adds branding columns to `pagewright.profiles`, a trigger that only lets Pro and Team accounts set them, and the `owner_branding()` function readers use. The logo is stored in the existing `pagewright-media` bucket under the owner's own folder, so no storage policy changes. Until it has run, the Branding page in the Dashboard says the update is needed and readers see the standard Pagewright reader.

## Account export and deletion (0016)

Run `supabase/migrations/0016_account_deletion.sql` in the SQL Editor. It is safe to run again. It adds two functions to the `pagewright` schema: `my_deletion_blockers()` (read-only) and `delete_my_data()`. Both act only on the signed-in user and run as `security definer` with an empty `search_path`; neither touches `auth.users`, so the sign-in shared with your other app stays.

In Profile settings, people can then export their data as JSON (this works without 0016) and delete their Pagewright account. The site deletes their files first (under their own folder in `pagewright-media` and `pagewright-private`, as the user), then `delete_my_data()` removes their rows. Deleting is refused while a plan subscription is active, trialing, past due or unpaid, or while any of their publications has buyers (those buyers keep access; the person must email support). A connected Stripe seller account is not closed by this. Until 0016 has run, the delete button explains that the "0016 database update" is needed and nothing is deleted.

## Teams (0017)

Run `supabase/migrations/0017_teams.sql` in the SQL Editor, after 0001-0016. It is safe to run again. It adds `teams`, `team_members` and `team_invites` to the `pagewright` schema, two columns on `publications` (`team_id`, `created_by`), the team functions (create, invite, accept, roles, leave, dissolve, team page, team statistics) and eight storage policies named `pagewright_team_*`. Nothing outside the `pagewright` schema and the two Pagewright buckets is touched. `auth.users` is not read at all: people are invited by Pagewright username only, because sign-up here does not confirm email addresses (so an email match could be claimed by someone else), and only the invited account can see and accept an invitation.

How it works: a team book is owned by the team owner (`publications.owner` is the owner, `team_id` is the team), so its files stay in `<owner id>/<book id>/`, plans and sales rules keep working, and a member who deletes their account can never remove team files. Roles: owner (everything), editor (add books, edit pages and details, delete the books they created, moderate comments), viewer (read the team's books, including private ones, and see the team statistics). Every team rule goes through `my_teams()`, which is empty unless the owner is on the Team plan right now, so a downgrade ends member access at once; the owner keeps every book and the team page shows not found.

Seats: `teams.seat_limit` cannot be changed from the browser. With 0018 it follows what the Team subscription pays for (5 to 25); for a plan set by hand it stays 5 unless you change it by hand, for example `update pagewright.teams set seat_limit = 10 where handle = 'my_team';` (1 to 25). Team books cannot be sold in this version. A person who owns a team that still has other members cannot delete their account (they remove the members or dissolve the team first).

To try it: set an account to the Team plan by hand (`update pagewright.profiles set plan = 'team' where handle = '...';`), open Dashboard, Team and create the team. Until 0017 has run, the Team page says "run the 0017 database update" and the rest of the site is unchanged. To undo it, the only supported route is `supabase/rollback.sql`, which removes the whole Pagewright schema.

## Team billing by card (0018)

Team is now bought on the Pricing page like Starter and Pro: **$79 a month includes 5 members, each extra member is $15 a month, up to 25 members in total.** Yearly takes 10% off: $853.20 a year, plus $162 a year for each extra member. The buyer picks the number of members on the Team card (and can change it later on the Plan page). More than 25 members stays "Contact us". The prices are in `supabase/functions/pw-billing/index.ts` (`TEAM`) and `pw-stripe-webhook/index.ts` (`TEAM_PRICES`), and for display in `js/plans.js` (`TEAM`); change all three together. No products or prices are needed in Stripe.

Do these steps in order (the database first, so the new functions never meet an old database):

1. **Database.** In the SQL Editor, run `supabase/migrations/0018_team_billing.sql`. It needs 0013 and 0017 to have run, is safe to run again, and changes nothing outside the `pagewright` schema. If you ever run 0013 or 0017 again, run 0018 again afterwards (they hold the older versions of the functions it replaces).
2. **Deploy the functions.** Redeploy `pw-billing` (Verify JWT **on**) and `pw-stripe-webhook` (Verify JWT **off**) from `supabase/functions`. No new secrets.
3. **Stripe permissions.** Nothing new is needed. Changing the members of a running Team uses `subscriptions.update`, which the Subscriptions **Write** permission from the Plan billing section already covers, and charging the pro rata amount straight away is done by Stripe itself. If the log shows a permissions error on a members change, the message names the missing permission (Invoices: Write is the likely one).
4. **Webhook events.** No new events: `customer.subscription.updated` (already added) carries every members change.
5. **Customer portal.** Keep "update subscription / switch plan" **off**. Members are changed on the Plan page, not in the portal.
6. **Try it.** Until 0018 is run the Team card on Pricing shows Contact us (the page checks for the database function `billing_team_ready`). After it: buy a Team with 6 members, check Dashboard > Plan shows "6 members" and Dashboard > Team shows "x of 6 seats used". On the Plan page change to 7: Stripe charges the pro rata amount at once and the page waits for the new number.

How it works: the webhook reads the subscription's items from Stripe: one Team base item, plus an optional extra-member item. Prices must match exactly (US dollars, every 1 month or 1 year, quantities 1 and up to 20), and the number of members is 5 plus the extra quantity. Any other mix of items switches nothing on. The plan and the members come from the price charged, never from metadata. The database sets `profiles.plan = 'team'` and `teams.seat_limit` to the members paid for, exactly. A team that already has more people than it pays for keeps them (a notice is logged) but cannot add anyone until it is under the limit. When the owner reduces members, `pw-billing` first checks the new number against the members plus pending invitations and lowers the limit at once (`billing_reserve_seats`), so invitations cannot refill seats that are being credited; if Stripe then refuses, the old limit is restored. A new team starts with the members the subscription pays for. A plan set by hand in SQL is still changed by email only; the Team card says so.

Members changes use `always_invoice` proration: added members are charged for the rest of the period immediately (so nobody has seats for free until the next renewal), and removed members are credited at once to the customer's Stripe balance for the next invoice. The change is made with `error_if_incomplete`, so a declined card changes nothing. The first extra member added to a Team that had none is billed under the Team product on the invoice (a Stripe limit: items added to a running subscription need an existing product).

## Text, contents and links from PDFs (0019)

Run `supabase/migrations/0019_page_text.sql` in the SQL Editor, after 0018. It is safe to run again and changes nothing outside the `pagewright` schema. It adds one table, `page_texts`: the text of each PDF page and the headings of the PDF's contents list that point at it, tied to the page's image. The text of a book for sale is locked the same way its page images are: visitors get the preview pages, buyers and the publisher get all of it.

Until it has run, publishing works as before (links in PDFs are still added on Starter and above, because they use 0010) and the reader shows no Search, Contents or Read as text for uploaded books. For books published earlier, open Edit pages and choose **Bring in**: it reads the kept original PDF again.

## Password-protected publications (0020)

Run `supabase/migrations/0020_book_passwords.sql` in the SQL Editor, after 0019. It is safe to run again. If you ever run 0006, 0007 or 0017 again, run 0020 again afterwards. Outside the `pagewright` schema it only makes sure the `pgcrypto` extension is on (Supabase projects have it) and adds one storage policy, `pagewright_password_select`, for the `pagewright-private` bucket.

It adds a fourth visibility, **Password** (Pro and Team). Passwords are stored scrambled (bcrypt) where the API cannot read them. The right password gives the reader's browser that book's key, and the database and file storage only open the book, its pages, text, comments and files for that key. A new password makes a new key, so everyone unlocks again. Signed file links already handed out last up to 6 hours. Wrong tries are limited to 10 per visitor in 15 minutes and 500 per book in an hour.

Until it has run, the Password choice is not shown and everything else works as before.

## Link clicks (0021)

Run `supabase/migrations/0021_link_clicks.sql` in the SQL Editor, after 0020. It is safe to run again and changes nothing outside the `pagewright` schema. It counts how many readers open each web or email link on a page, and shows it under Statistics for Pro and Team. Clicks are kept with the anonymous reading session, once per reader and link. Counting starts when it has run; earlier clicks were never recorded.

Until it has run, the Link clicks section is not shown and everything else works as before.

## Paid features (0022)

Run `supabase/migrations/0022_paid_features.sql` in the SQL Editor, after 0021. It is safe to run again and changes no data. From then on the database refuses a new or changed price unless the publisher is on Pro or Team, and refuses new uploaded videos on Free. Books already for sale keep selling, and published videos keep playing. View counts and the GIF maker are limited by the site, not by the database.

## Link safety (0023 and pw-links)

Readers see where a link goes before it opens and can report it, and you can block a website. With a Google key it also checks links against Google's Web Risk lists when they are added and again when a reader opens one (an answer is kept for a day).

**State on December 22, 2026:** steps 1 to 4 are done, but Google answers 403 until its billing account has received a one-time prepayment, so the site runs without the lookup and its pages do not promise one. If Google starts answering, the checks begin by themselves; then the Features, Help and Pricing texts can mention them. To stop links being sent to Google at all, delete the `WEB_RISK_KEY` secret (and the Google entry in the privacy policy).

1. Run `supabase/migrations/0023_link_safety.sql` in the SQL Editor, after 0022. It is safe to run again and changes nothing outside the `pagewright` schema.
2. In Google Cloud, choose or create a project with billing on, and enable the **Web Risk API**. Under **APIs & Services > Credentials** create an API key and restrict it to the Web Risk API. The first 100,000 lookups a month are free; the database stops at 3,000 a day, so this use stays below that. A budget alert in Google Cloud is still a good idea.
3. In Supabase, **Edge Functions > Secrets**, add `WEB_RISK_KEY` with that key. `PW_FUNCTIONS_SECRET` is already there from the payment functions.
4. Deploy `pw-links` with "Verify JWT" **off**, pasting `supabase/functions/pw-links/index.ts`. Visitors without an account use it too.

To test it, add the link `http://testsafebrowsing.appspot.com/s/malware.html` (a harmless test page of Google's) to a page: it should be refused.

Reports and blocking, in the SQL Editor:

- `select * from pagewright.link_report_list;` shows what readers reported.
- `select pagewright.block_site('example.com');` blocks a site and everything under it. This works without Google.
- `select pagewright.unblock_site('example.com');` undoes that.

Google looks at the link itself. A short link (bit.ly and similar) can hide a dangerous site behind it.

## Limits on the free plan

- **50 MB per file.** The free Supabase plan stops there. Set `SERVER_MAX_FILE_MB` in `js/config.js` to 50 if you stay on it, so the site does not offer more. Photos and PDF pages are resized in the browser, so they are much smaller. See Bigger files below.
- **1 GB of storage in total** for the whole project, shared with your other app. A 20-page PDF typically takes 2 to 6 MB once published. Videos take their full size.
- **Sign-in emails are rate limited.** Supabase's built-in mailer sends only a few emails per hour per project, and it is meant for testing. If people report that the link never arrived, connect your own email provider under **Authentication > Emails > SMTP Settings** (Resend, Postmark, Brevo and others have free tiers). Your other app shares this limit.
- Free projects **pause after a week without activity**. Open the dashboard and choose **Restore** to wake one up.

## Bigger files (0024)

Files can be up to 50 MB on Free, 100 MB on Starter and 250 MB on Pro and Team. This needs a paid Supabase plan.

1. In Supabase, open **Storage > Settings** and set the global file size limit to 250 MB or more.
2. Run `supabase/migrations/0024_bigger_files.sql` in the SQL Editor, after 0023. It raises the limit on both buckets and makes the server check each plan's size. It ends with two rows that should both say 250.

The numbers live in two places: `PLAN_FILE_MB` in `js/config.js` (what the site shows and checks first) and `plan_file_bytes()` in 0024 (what the server enforces). Change both together, and keep the bucket limit and `SERVER_MAX_FILE_MB` at the largest of them. Running 0001 or 0006 again puts the buckets back to 50 MB; run 0024 again after that. 0014 is an older version of this step and is not needed.

Files above 6 MB are uploaded in pieces (`js/bigupload.js`), so a dropped connection carries on instead of starting over.

Watch the cost: large videos use storage and, each time they are watched, downloads. Supabase shows both under **Usage**, and its spend cap stops surprises.

## The Free limit (0025)

Run `supabase/migrations/0025_free_book_limit.sql` in the SQL Editor, after 0024. It is safe to run again and changes no data. It ends with one row that says `ready, 5 publications on Free`. From then on the database refuses a sixth published publication on a Free account. An account that already has more keeps them all and can edit them, and can add a new one when it has fewer than 5. Unfinished uploads do not count. Team books follow the team owner's plan.

The number lives in two places: `FREE_BOOKS` in `js/config.js` (what the site shows and checks first) and `free_limit` in 0025 (what the database enforces). Change both together.

## Video formats

MP4 (H.264) plays in every browser. WebM plays everywhere except some older iPhones. MOV files from iPhones often use HEVC, which many browsers on Windows and Android cannot play. Pagewright warns you when your own browser cannot preview a file. HEIC photos are not accepted: convert them to JPEG first.

## Removing Pagewright from the project

1. **Storage > pagewright-media > Empty bucket**, and the same for **pagewright-private** if you ran 0006. Supabase does not allow deleting stored files with SQL.
2. In the **SQL Editor**, paste and run `supabase/rollback.sql`. It drops the `pagewright` schema (all publications, pages and profiles) and its four storage policies.
3. **Storage > pagewright-media > Delete bucket** (and pagewright-private). Newer Supabase projects block deleting buckets with SQL, so the script leaves the bucket and prints a notice; delete it from the Storage page.
4. Remove `pagewright` from **Exposed schemas**, and remove the two Pagewright **Redirect URLs**.
5. Empty the values in `js/config.js` to return the site to local-only mode.

Nothing belonging to your other app is affected.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| Only the samples appear, and the console says the schema "must be one of the following" | Step 3: add `pagewright` to Exposed schemas. |
| The email link opens the other app's site | Step 4: the Pagewright URL is missing from Redirect URLs. |
| "Sign-in failed: ... code verifier" | The link was opened in a different browser. Request a new link and open it in the same one. |
| "Too many sign-in emails" | The built-in mailer's limit was reached. Wait, or set up SMTP. |
| Upload fails with "row-level security" | Run the whole migration again (step 2), then sign out and back in. |
