// Runs supabase/migrations/0001..0025 on a real Postgres (PGlite, in memory) with a minimal stand-in
// for what Supabase provides, then plays scenarios as different users to check Row Level Security,
// the team functions and storage policies. Nothing here touches a real project.
//
//   cd tools && npm i && node dbtest.mjs
//
// What the stand-ins model: roles anon/authenticated/service_role, auth.users + auth.uid()/auth.jwt()
// (read from request.jwt.claims), storage.buckets/objects with RLS and storage.foldername(). What they
// cannot model: PostgREST (column-level API behaviour is exercised through plain SQL as the role, which
// is the same privilege check), Supabase's real storage API, auth confirmation flows, pg_net/cron.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const migDir = join(root, 'supabase', 'migrations');
const db = new PGlite({ extensions: { pgcrypto } });

const STUBS = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;

create schema extensions; -- where Supabase keeps pgcrypto

create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now());
create function auth.jwt() returns jsonb language sql stable as
  $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
create function auth.role() returns text language sql stable as
  $$ select auth.jwt() ->> 'role' $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;
-- like Supabase: the API roles cannot read auth.users directly.

create schema storage;
create table storage.buckets (
  id text primary key, name text not null, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[], created_at timestamptz default now());
create table storage.objects (
  id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets (id),
  name text, owner uuid, metadata jsonb, created_at timestamptz default now(), unique (bucket_id, name));
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language plpgsql immutable as $$
declare _parts text[];
begin
  select string_to_array(name, '/') into _parts;
  return _parts[1:array_length(_parts, 1) - 1];
end $$;
grant usage on schema storage to anon, authenticated, service_role;
grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;
`;

const results = [];
const test = async (name, fn) => {
  try { await fn(); results.push([name, true]); console.log(`PASS  ${name}`); }
  catch (e) { results.push([name, false, e.message]); console.log(`FAIL  ${name}\n        ${e.message}`); }
};
const ok = (c, msg) => { if (!c) throw new Error(msg || 'assertion failed'); };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg || 'not equal'}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

const U = {};
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Run SQL as a user (null = anon) with their JWT claims; always returns to the superuser. */
async function as(user, sql, params = []) {
  const id = user ? U[user].id : null;
  const claims = id ? { sub: id, role: 'authenticated', email: U[user].email } : { role: 'anon' };
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
  await db.exec(`set role ${id ? 'authenticated' : 'anon'}`);
  try { return await db.query(sql, params); } finally { await db.exec('reset role'); }
}
const rows = async (user, sql, params) => (await as(user, sql, params)).rows;
const val = async (user, sql, params) => Object.values((await rows(user, sql, params))[0] || {})[0];
/** The statement must fail, and the error text (or SQLSTATE) must match `expect` (a RegExp or string). */
const denied = async (user, sql, params, expect) => {
  if (!expect) throw new Error('denied() needs the expected error text or SQLSTATE');
  let err;
  try { await as(user, sql, params); } catch (e) { err = e; }
  if (!err) throw new Error(`expected an error matching ${expect}: ${sql.slice(0, 80)}`);
  const text = `${err.message} [${err.code || ''}]`;
  const hit = expect instanceof RegExp ? expect.test(text) : text.includes(expect);
  if (!hit) throw new Error(`wrong error for ${sql.slice(0, 60)}: got "${text}", expected ${expect}`);
  return err.message;
};
const root_ = (sql, params) => db.query(sql, params);

// ------------------------------------------------------------------ boot
async function boot() {
  await db.exec(STUBS);
  const files = readdirSync(migDir).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  for (const f of files) {
    try { await db.exec(readFileSync(join(migDir, f), 'utf8')); }
    catch (e) { throw new Error(`migration ${f} failed: ${e.message}`); }
  }
  return files;
}

async function makePub(user, { id, owner, team = null, title = 'Book', visibility = null, status = 'published' }) {
  const cols = ['id', 'owner', 'kind', 'title', 'page_count', 'status'];
  const vals = [id, owner, 'book', title, 1, status];
  if (team) { cols.push('team_id'); vals.push(team); }
  if (visibility) { cols.push('visibility'); vals.push(visibility); }
  await as(user, `insert into pagewright.publications (${cols.join(',')}) values (${vals.map((_, i) => `$${i + 1}`).join(',')})`, vals);
}
const addPage = (user, pubId, path = 'x') => as(user, 'insert into pagewright.pages (publication_id, idx, type, path, width, height) values ($1, 0, $2, $3, 10, 10)', [pubId, 'image', path]);
const putObject = (user, bucket, name) => as(user, 'insert into storage.objects (bucket_id, name) values ($1, $2)', [bucket, name]);

async function main() {
  const files = await boot();
  console.log(`Ran ${files.length} migrations (${files[0]} .. ${files[files.length - 1]}).`);

  // Users: owner (team plan), two editors, a viewer, an outsider, a plain free user.
  const people = [['owner', 1, 'owner@x.test'], ['ed1', 2, 'ed1@x.test'], ['ed2', 3, 'ed2@x.test'], ['viewer', 4, 'viewer@x.test'], ['outsider', 5, 'out@x.test'], ['plain', 6, 'plain@x.test']];
  for (const [k, n, email] of people) {
    U[k] = { id: uuid(n), email };
    await root_('insert into auth.users (id, email) values ($1, $2)', [U[k].id, email]);
    await as(k, 'select pagewright.ensure_profile()');
    await root_('update pagewright.profiles set handle = $1 where id = $2', [`${k}_h`, U[k].id]);
  }
  await root_("update pagewright.profiles set plan = 'team' where id = $1", [U.owner.id]);
  const T = {}; // team id, set below
  const PRIV = 'pagewright-private';
  const MEDIA = 'pagewright-media';

  await test('0017 runs a second time (idempotent)', async () => {
    await db.exec(readFileSync(join(migDir, '0017_teams.sql'), 'utf8'));
  });

  await test('create_team: only on the Team plan, one per owner, address checks', async () => {
    await denied('plain', "select pagewright.create_team('plain_team', 'Plain')", [], /Team plan/);
    await denied('owner', "select pagewright.create_team('plain_h', 'X')", [], /taken/);
    await denied('owner', "select pagewright.create_team('Bad Handle', 'X')", [], /3 to 30/);
    const r = await val('owner', "select pagewright.create_team('north_press', 'North Press')");
    T.id = r.team_id;
    ok(T.id, 'no team id');
    await denied('owner', "select pagewright.create_team('north_two', 'Two')", [], /already have a team/);
    eq(await val('owner', 'select count(*)::int from pagewright.team_members'), 1);
  });

  await test('tables are not writable by the API roles (seat_limit, members, invites, teams)', async () => {
    await denied('owner', "update pagewright.teams set seat_limit = 25", [], /permission denied/);
    await denied('owner', "insert into pagewright.teams (owner, name) values ($1, 'x')", [U.owner.id], /permission denied/);
    await denied('ed1', "insert into pagewright.team_members (team_id, user_id, role) values ($1, $2, 'owner')", [T.id, U.ed1.id], /permission denied/);
    await denied('ed1', "insert into pagewright.team_invites (team_id, invitee, role) values ($1, $2, 'editor')", [T.id, U.ed1.id], /permission denied/);
    await denied(null, 'select seat_limit from pagewright.teams', [], /permission denied/);
    await denied('owner', 'select invites_today from pagewright.teams', [], /permission denied/);
  });

  await test('invite by username only: email targets and unknown usernames are refused with clear errors', async () => {
    await denied('owner', "select pagewright.invite_member('ed2@x.test', 'editor')", [], /Invite people by their Pagewright username/);
    await denied('owner', "select pagewright.invite_member('@ed2@x.test', 'editor')", [], /Invite people by their Pagewright username/);
    await denied('owner', "select pagewright.invite_member('no', 'editor')", [], /Invite people by their Pagewright username/);
    await denied('owner', "select pagewright.invite_member('nobody_here', 'editor')", [], /No Pagewright user with that username/);
    await denied('owner', "select pagewright.invite_member('owner_h', 'editor')", [], /already on the team/);
    await denied('ed1', "select pagewright.invite_member('ed2_h', 'editor')", [], /do not own a team/);
    await denied('owner', "select pagewright.invite_member('ed1_h', 'owner')", [], /editor or viewer/);
    eq(await val('owner', 'select count(*)::int from pagewright.team_invites'), 0, 'a refused invite left a row');
    const a = await val('owner', "select pagewright.invite_member('ed1_h', 'editor')");
    const b = await val('owner', "select pagewright.invite_member('@ED2_H', 'editor')");
    await as('owner', "select pagewright.invite_member('viewer_h', 'viewer')");
    eq(a.ok, true); eq(b.ok, true);
    const list = await rows('owner', 'select invitee::text, role from pagewright.team_invites order by created_at');
    eq(list.length, 3);
    eq(list.map((r) => r.invitee), [U.ed1.id, U.ed2.id, U.viewer.id]);
  });

  await test('seat limit: a new invite fails, re-inviting someone already invited does not', async () => {
    await as('owner', "select pagewright.invite_member('plain_h', 'viewer')"); // 4th pending + owner = 5 seats
    await denied('owner', "select pagewright.invite_member('outsider_h', 'editor')", [], /seats are used/);
    await as('owner', "select pagewright.invite_member('ed1_h', 'viewer')"); // refreshes, no free seat needed
    await as('owner', "select pagewright.invite_member('ed1_h', 'editor')");
    eq(await val('owner', 'select count(*)::int from pagewright.team_invites'), 4);
    const plainInv = await val('owner', 'select id from pagewright.team_invites where invitee = $1', [U.plain.id]);
    await as('outsider', 'select pagewright.cancel_invite($1)', [plainInv]); // not the owner: deletes nothing
    eq(await val('owner', 'select count(*)::int from pagewright.team_invites'), 4, 'a non-owner cancelled an invite');
    await as('owner', 'select pagewright.cancel_invite($1)', [plainInv]);
    eq(await val('owner', 'select count(*)::int from pagewright.team_invites'), 3);
  });

  await test('invitations: only the invited account (by uid) can see, accept or decline; a matching email gives nothing', async () => {
    // Another account that signed up with ed2\'s email address (sign-up does not confirm emails).
    U.imposter = { id: uuid(7), email: U.ed2.email };
    await root_('insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())', [U.imposter.id, U.imposter.email]);
    await as('imposter', 'select pagewright.ensure_profile()');
    eq((await val('imposter', 'select pagewright.my_invites()')).length, 0, 'imposter sees the invitation');
    eq((await val('outsider', 'select pagewright.my_invites()')).length, 0);
    const e1 = await val('ed1', 'select pagewright.my_invites()');
    eq(e1.length, 1);
    const e2 = await val('ed2', 'select pagewright.my_invites()');
    eq(e2.length, 1);
    await denied('imposter', 'select pagewright.accept_invite($1)', [e2[0].id], /no longer available/);
    await denied('outsider', 'select pagewright.accept_invite($1)', [e1[0].id], /no longer available/);
    await as('imposter', 'select pagewright.decline_invite($1)', [e2[0].id]);
    eq(await val('owner', 'select count(*)::int from pagewright.team_invites'), 3, 'imposter declined someone else\'s invitation');
    await as('ed1', 'select pagewright.accept_invite($1)', [e1[0].id]);
    await as('ed2', 'select pagewright.accept_invite($1)', [e2[0].id]);
    const v = await val('viewer', 'select pagewright.my_invites()');
    await as('viewer', 'select pagewright.accept_invite($1)', [v[0].id]);
    eq(await val('owner', 'select count(*)::int from pagewright.team_members'), 4);
    eq(await val('owner', 'select count(*)::int from pagewright.team_invites'), 0);
    eq(await val('ed1', "select role from pagewright.team_members where user_id = $1", [U.ed1.id]), 'editor');
    eq(await val('outsider', 'select count(*)::int from pagewright.team_members'), 0, 'outsider sees members');
    eq(await val('imposter', 'select count(*)::int from pagewright.team_members'), 0, 'imposter sees members');
  });

  const P = { e1: uuid(101), e2: uuid(102), priv: uuid(103), personal: uuid(104), e1pub: uuid(105) };
  await test('editor creates a team book, its pages and files, edits it; created_by is the editor', async () => {
    await makePub('ed1', { id: P.e1, owner: U.owner.id, team: T.id, title: 'E1 book', status: 'draft' });
    eq(await val('ed1', 'select created_by from pagewright.publications where id = $1', [P.e1]), U.ed1.id);
    await putObject('ed1', MEDIA, `${U.owner.id}/${P.e1}/p-0001.webp`);
    await addPage('ed1', P.e1, `${U.owner.id}/${P.e1}/p-0001.webp`);
    await as('ed1', "update pagewright.publications set status = 'published', title = 'E1 book v2' where id = $1", [P.e1]);
    eq(await val('ed1', 'select title from pagewright.publications where id = $1', [P.e1]), 'E1 book v2');
    await as('ed1', "update pagewright.pages set links = '[]' where publication_id = $1", [P.e1]);
    eq(await val('owner', 'select owner::text from pagewright.publications where id = $1', [P.e1]), U.owner.id);
  });

  await test('editor 2 creates a private team book with private files and pages', async () => {
    await makePub('ed2', { id: P.priv, owner: U.owner.id, team: T.id, title: 'Secret', visibility: 'private' });
    await putObject('ed2', PRIV, `${U.owner.id}/${P.priv}/p-0001.webp`);
    await addPage('ed2', P.priv, `${U.owner.id}/${P.priv}/p-0001.webp`);
  });

  await test('an editor cannot delete another editor\'s book row or files; the creator can', async () => {
    const r = await as('ed1', 'delete from pagewright.publications where id = $1 returning id', [P.priv]);
    eq(r.rows.length, 0, 'row deleted');
    const f = await as('ed1', "delete from storage.objects where bucket_id = $1 and name like $2 returning name", [PRIV, `${U.owner.id}/${P.priv}/%`]);
    eq(f.rows.length, 0, 'file deleted');
    eq(await val('owner', "select count(*)::int from storage.objects where bucket_id = 'pagewright-private'"), 1);
    // own book: files first (needs the row), then the row
    await putObject('ed1', MEDIA, `${U.owner.id}/${P.e1}/p-0002.webp`);
    const f1 = await as('ed1', "delete from storage.objects where bucket_id = $1 and name like $2 returning name", [MEDIA, `${U.owner.id}/${P.e1}/%`]);
    eq(f1.rows.length, 2, 'creator could not delete own files');
    const d = await as('ed1', 'delete from pagewright.publications where id = $1 returning id', [P.e1]);
    eq(d.rows.length, 1, 'creator could not delete own row');
  });

  await test('a viewer reads a private team book, its pages and files, but cannot write', async () => {
    eq(await val('viewer', 'select count(*)::int from pagewright.publications where id = $1', [P.priv]), 1);
    eq(await val('viewer', 'select count(*)::int from pagewright.pages where publication_id = $1', [P.priv]), 1);
    eq(await val('viewer', "select count(*)::int from storage.objects where bucket_id = 'pagewright-private'"), 1);
    eq((await as('viewer', "update pagewright.publications set title = 'hax' where id = $1 returning id", [P.priv])).rows.length, 0);
    eq((await as('viewer', 'delete from pagewright.publications where id = $1 returning id', [P.priv])).rows.length, 0);
    await denied('viewer', "insert into storage.objects (bucket_id, name) values ($1, $2)", [PRIV, `${U.owner.id}/${P.priv}/hax.webp`], /row-level security/);
    await denied('viewer', "insert into pagewright.pages (publication_id, idx, type, path) values ($1, 5, 'image', 'x')", [P.priv], /row-level security/);
    await denied('viewer', "insert into pagewright.publications (id, owner, kind, title, page_count, status, team_id) values ($1, $2, 'book', 't', 1, 'draft', $3)", [uuid(199), U.owner.id, T.id], /row-level security/);
    eq((await as('viewer', "delete from storage.objects where bucket_id = $1 returning name", [PRIV])).rows.length, 0, 'viewer deleted a file');
  });

  await test('an outsider sees no private team book, page, file or member', async () => {
    eq(await val('outsider', 'select count(*)::int from pagewright.publications where id = $1', [P.priv]), 0);
    eq(await val('outsider', 'select count(*)::int from pagewright.pages where publication_id = $1', [P.priv]), 0);
    eq(await val('outsider', 'select count(*)::int from storage.objects'), 0);
    eq(await val(null, 'select count(*)::int from pagewright.publications where id = $1', [P.priv]), 0, 'anon sees private');
    eq(await val('outsider', 'select count(*)::int from pagewright.team_invites'), 0);
  });

  await test('editors cannot reach the owner\'s brand folder or personal books\' files', async () => {
    await root_("insert into storage.objects (bucket_id, name) values ('pagewright-media', $1), ('pagewright-media', $2)", [`${U.owner.id}/brand/logo.png`, `${U.owner.id}/${P.personal}/p-0001.webp`]);
    await root_('insert into pagewright.publications (id, owner, kind, title, page_count, status) values ($1, $2, \'book\', \'Mine\', 1, \'published\')', [P.personal, U.owner.id]);
    const names = (await rows('ed1', "select name from storage.objects where bucket_id = 'pagewright-media'")).map((r) => r.name);
    ok(!names.some((n) => n.includes('/brand/') || n.includes(P.personal)), `editor sees ${names}`);
    await denied('ed1', "insert into storage.objects (bucket_id, name) values ('pagewright-media', $1)", [`${U.owner.id}/brand/evil.png`], /row-level security/);
    await denied('ed1', "insert into storage.objects (bucket_id, name) values ('pagewright-media', $1)", [`${U.owner.id}/${P.personal}/evil.png`], /row-level security/);
    eq((await as('ed1', "delete from storage.objects where name like $1 returning name", [`${U.owner.id}/brand/%`])).rows.length, 0);
  });

  await test('nobody can attach a book to a foreign team or change team_id afterwards', async () => {
    await denied('outsider', "insert into pagewright.publications (id, owner, kind, title, page_count, status, team_id) values ($1, $2, 'book', 't', 1, 'draft', $3)", [uuid(200), U.outsider.id, T.id], /row-level security/);
    await denied('outsider', "insert into pagewright.publications (id, owner, kind, title, page_count, status, team_id) values ($1, $2, 'book', 't', 1, 'draft', $3)", [uuid(201), U.owner.id, T.id], /row-level security/);
    await denied('ed1', "insert into pagewright.publications (id, owner, kind, title, page_count, status, team_id) values ($1, $2, 'book', 't', 1, 'draft', $3)", [uuid(202), U.ed1.id, T.id], /row-level security/);
    await denied('ed1', "update pagewright.publications set team_id = null where id = $1", [P.priv], /permission denied/);
    await denied('outsider', "select pagewright.move_pub_to_team($1, $2)", [P.personal, T.id], /Only the team owner/);
  });

  await test('editors cannot move pages out of a team book into a book they do not control', async () => {
    await denied('ed2', "update pagewright.pages set publication_id = $1 where publication_id = $2", [P.personal, P.priv], /row-level security/);
  });

  await test('team books cannot get a price; a book with a price cannot join a team', async () => {
    await denied('ed2', 'update pagewright.publications set price_cents = 500 where id = $1', [P.priv], /cannot be sold/);
    await denied('owner', 'update pagewright.publications set price_cents = 500 where id = $1', [P.priv], /cannot be sold/);
    await root_('update pagewright.publications set price_cents = 500 where id = $1', [P.personal]).catch(() => {});
    // The sale trigger wants a Stripe seller account for a price, so set the price past it.
    await root_('alter table pagewright.publications disable trigger publications_sale_check');
    await root_('update pagewright.publications set price_cents = 500 where id = $1', [P.personal]);
    await root_('alter table pagewright.publications enable trigger publications_sale_check');
    await denied('owner', 'select pagewright.move_pub_to_team($1, $2)', [P.personal, T.id], /price or buyers/);
    await root_('alter table pagewright.publications disable trigger publications_sale_check');
    await root_('update pagewright.publications set price_cents = null where id = $1', [P.personal]);
    await root_('alter table pagewright.publications enable trigger publications_sale_check');
  });

  await test('owner moves a personal book into the team and back out', async () => {
    await as('owner', 'select pagewright.move_pub_to_team($1, $2)', [P.personal, T.id]);
    eq(await val('viewer', 'select count(*)::int from pagewright.publications where id = $1', [P.personal]), 1);
    await as('owner', 'select pagewright.move_pub_out_of_team($1)', [P.personal]);
    eq(await val('viewer', 'select count(*)::int from pagewright.publications where id = $1', [P.personal]), 1, 'published public book stays readable');
    eq(await val('owner', 'select team_id from pagewright.publications where id = $1', [P.personal]), null);
  });

  await test('team statistics: readers counted, team reading not, outsiders refused, get_stats excludes team books', async () => {
    await root_("update pagewright.publications set status = 'published', visibility = 'public' where id = $1", [P.e2]).catch(() => {});
    await makePub('ed2', { id: P.e2, owner: U.owner.id, team: T.id, title: 'E2 public' });
    await addPage('ed2', P.e2, 'p');
    const sid = () => crypto.randomUUID();
    await as(null, 'select pagewright.record_reading($1, $2, $3, 10, false)', [sid(), P.e2, [1]]);
    await as('viewer', 'select pagewright.record_reading($1, $2, $3, 10, false)', [sid(), P.e2, [1]]);
    await as('outsider', 'select pagewright.record_reading($1, $2, $3, 10, false)', [sid(), P.e2, [1]]);
    const s = await val('viewer', 'select pagewright.team_stats($1, null, 30)', [T.id]);
    eq(Number(s.readers), 2, 'readers (anon + outsider, not the viewer)');
    eq(s.full, true);
    const one = await val('owner', 'select pagewright.team_stats($1, $2, 30)', [T.id, P.e2]);
    eq(Number(one.readers), 2);
    await denied('outsider', 'select pagewright.team_stats($1, null, 30)', [T.id], /not available/);
    await denied('ed1', 'select pagewright.team_stats($1, $2, 30)', [T.id, P.personal], /not in this team/);
    const g = await val('owner', 'select pagewright.get_stats(null, 30)');
    eq(Number(g.readers), 0, 'get_stats counted team books');
  });

  await test('comments: team members can comment on a team book; outsiders cannot see or add', async () => {
    await as('viewer', "insert into pagewright.comments (publication_id, body) values ($1, 'hi')", [P.priv]).catch(() => {});
    // the private book is a draft-less published private book: members may read comments
    await root_("insert into pagewright.comments (publication_id, body, author) values ($1, 'seed', $2)", [P.priv, U.owner.id]);
    ok((await val('viewer', 'select count(*)::int from pagewright.comments where publication_id = $1', [P.priv])) >= 1, 'viewer cannot read comments');
    eq(await val('outsider', 'select count(*)::int from pagewright.comments where publication_id = $1', [P.priv]), 0);
    eq((await as('ed1', "delete from pagewright.comments where body = 'seed' returning id")).rows.length, 1, 'editor moderation');
  });

  await test('team_profile: public books only, null for unknown teams', async () => {
    const t = await val(null, "select pagewright.team_profile('north_press')");
    eq(t.team.name, 'North Press');
    ok(t.pubs.includes(P.e2) && !t.pubs.includes(P.priv), 'only public books');
    eq(await val(null, "select pagewright.team_profile('nope_nope')"), null);
  });

  await test('role changes and removal: a removed member loses access at once', async () => {
    await as('owner', "select pagewright.set_member_role($1, $2, 'viewer')", [T.id, U.ed2.id]);
    await denied('ed2', "insert into pagewright.pages (publication_id, idx, type, path) values ($1, 9, 'image', 'x')", [P.priv], /row-level security/);
    await denied('ed1', "select pagewright.set_member_role($1, $2, 'viewer')", [T.id, U.ed2.id], /Only the team owner/);
    await as('owner', "select pagewright.set_member_role($1, $2, 'editor')", [T.id, U.ed2.id]);
    await as('owner', 'select pagewright.remove_member($1, $2)', [T.id, U.viewer.id]);
    eq(await val('viewer', 'select count(*)::int from pagewright.publications where id = $1', [P.priv]), 0);
    eq(await val('viewer', 'select count(*)::int from storage.objects'), 0);
    eq(await val('viewer', 'select count(*)::int from pagewright.team_members'), 0);
    await denied('viewer', "select pagewright.team_stats($1, null, 30)", [T.id], /not available/);
    eq(await val('owner', "select count(*)::int from pagewright.team_members where role = 'owner'"), 1, 'owner row kept');
    await as('owner', 'select pagewright.remove_member($1, $2)', [T.id, U.owner.id]);
    eq(await val('owner', "select count(*)::int from pagewright.team_members where role = 'owner'"), 1, 'owner row cannot be removed');
  });

  await test('downgrade: members lose access at once, the owner keeps and can still edit every book', async () => {
    await root_("update pagewright.profiles set plan = 'pro' where id = $1", [U.owner.id]);
    for (const m of ['ed1', 'ed2']) {
      eq(await val(m, "select count(*)::int from pagewright.publications where team_id is not null and visibility = 'private'"), 0, `${m} still sees private books`);
      eq(await val(m, 'select count(*)::int from storage.objects'), 0, `${m} still sees files`);
      eq(await val(m, 'select pagewright.my_teams(\'viewer\')::text'), '{}');
    }
    await denied('ed2', "insert into pagewright.publications (id, owner, kind, title, page_count, status, team_id) values ($1, $2, 'book', 't', 1, 'draft', $3)", [uuid(210), U.owner.id, T.id], /row-level security/);
    eq(await val('owner', 'select count(*)::int from pagewright.publications where team_id is not null'), 2, 'owner lost books');
    eq((await as('owner', "update pagewright.publications set title = 'Still mine' where id = $1 returning id", [P.priv])).rows.length, 1);
    eq(await val('owner', "select count(*)::int from storage.objects where bucket_id = 'pagewright-private'"), 1, 'owner file access');
    eq(await val(null, "select pagewright.team_profile('north_press')"), null, 'team page not found');
    const g = await val('owner', 'select pagewright.get_stats(null, 30)');
    eq(Number(g.readers), 2, 'owner stats of paused team books');
    eq((await val('owner', 'select pagewright.my_team_roles()'))[0].active, false);
    await denied('owner', "select pagewright.invite_member('new@x.test', 'editor')", [], /paused/);
    await root_("update pagewright.profiles set plan = 'team' where id = $1", [U.owner.id]);
    eq(await val('ed1', "select count(*)::int from pagewright.publications where team_id is not null and visibility = 'private'"), 1, 'access returns with the plan');
  });

  await test('an owner with members cannot delete their account; a member can leave and delete theirs', async () => {
    eq((await val('owner', 'select pagewright.my_deletion_blockers()')).team_members_other, 2);
    await denied('owner', 'select pagewright.delete_my_data()', [], /other members/);
    eq(await val('owner', 'select count(*)::int from pagewright.team_members'), 3, 'nothing deleted');
    const r = await val('ed1', 'select pagewright.delete_my_data()');
    eq(r.profiles, 1);
    eq(await val('owner', 'select count(*)::int from pagewright.team_members'), 2);
    eq(await val('owner', 'select count(*)::int from pagewright.publications where team_id is not null'), 2, 'member deletion wiped team books');
  });

  await test('dissolve: books become personal, then the owner can delete the account', async () => {
    await as('ed2', 'select pagewright.leave_team($1)', [T.id]);
    await denied('ed2', 'select pagewright.dissolve_team($1)', [T.id], /Only the team owner/);
    await as('owner', 'select pagewright.dissolve_team($1)', [T.id]);
    eq(await val('owner', 'select count(*)::int from pagewright.publications where team_id is not null'), 0);
    eq(await val('owner', 'select count(*)::int from pagewright.teams'), 0);
    eq((await val('owner', 'select pagewright.my_deletion_blockers()')).team_members_other, 0);
    const r = await val('owner', 'select pagewright.delete_my_data()');
    eq(r.profiles, 1);
  });

  await test('regression: a user without a team publishes, reads, edits and deletes as before', async () => {
    const id = uuid(300);
    await makePub('plain', { id, owner: U.plain.id, title: 'Plain', status: 'draft' });
    await addPage('plain', id, `${U.plain.id}/${id}/p.webp`);
    await putObject('plain', MEDIA, `${U.plain.id}/${id}/p.webp`);
    await as('plain', "update pagewright.publications set status = 'published' where id = $1", [id]);
    eq(await val(null, 'select count(*)::int from pagewright.publications where id = $1', [id]), 1, 'anon read');
    eq(await val(null, 'select count(*)::int from pagewright.pages where publication_id = $1', [id]), 1, 'anon pages');
    eq(await val('outsider', 'select count(*)::int from pagewright.publications where id = $1', [id]), 1);
    eq((await as('outsider', "update pagewright.publications set title = 'x' where id = $1 returning id", [id])).rows.length, 0, 'foreign edit');
    eq((await as('outsider', 'delete from pagewright.publications where id = $1 returning id', [id])).rows.length, 0, 'foreign delete');
    eq(await val('plain', "select count(*)::int from storage.objects where bucket_id = 'pagewright-media'"), 1, 'own files');
    eq(await val('outsider', "select count(*)::int from storage.objects where bucket_id = 'pagewright-media'"), 0, 'foreign files');
    const s = await val('plain', 'select pagewright.get_stats(null, 30)');
    ok(s && 'readers' in s, 'get_stats shape');
    eq((await as('plain', 'delete from storage.objects where bucket_id = $1 returning name', [MEDIA])).rows.length, 1);
    eq((await as('plain', 'delete from pagewright.publications where id = $1 returning id', [id])).rows.length, 1);
    eq(await val('plain', 'select pagewright.my_teams(\'viewer\')::text'), '{}');
    eq(await val('plain', 'select pagewright.my_team_roles()::text'), '[]');
  });

  await test('0017 runs again on a database that has team data', async () => {
    await db.exec(readFileSync(join(migDir, '0017_teams.sql'), 'utf8'));
  });

  // ---------------------------------------------------------------- 0018: Team billing
  const fnSecret = (await root_("select value from pagewright.app_secrets where name = 'functions'")).rows[0].value;
  // billing_apply_subscription as the Edge Function calls it (anon role, the shared secret).
  const apply = (secret, { uid = U.plain.id, customer = 'cus_t1', sub = 'sub_t1', plan = 'team', interval = 'month', status = 'active', seats = null, force = false } = {}) =>
    as(null, 'select pagewright.billing_apply_subscription($1, $2::uuid, $3, $4, $5, $6, $7, null::timestamptz, false, false, $8, $9::int)',
      [secret, uid, customer, sub, plan, interval, status, force, seats]);
  const prof = async () => (await root_('select plan from pagewright.profiles where id = $1', [U.plain.id])).rows[0].plan;
  const limit = async () => (await root_('select seat_limit from pagewright.teams where owner = $1', [U.plain.id])).rows[0]?.seat_limit;
  const subSeats = async () => (await root_('select seats from pagewright.subscriptions where owner = $1', [U.plain.id])).rows[0]?.seats;

  await test('0018 runs a second time (idempotent)', async () => {
    await db.exec(readFileSync(join(migDir, '0018_team_billing.sql'), 'utf8'));
    eq(await val(null, 'select pagewright.billing_team_ready()'), true);
  });

  await test('billing functions refuse without the secret, and clients cannot write plan, seats or subscriptions', async () => {
    const bad = 'x'.repeat(40);
    await denied(null, "select pagewright.billing_get($1, $2::uuid, false)", [bad, U.plain.id], /Not allowed/);
    await denied(null, "select pagewright.billing_team_usage($1, $2::uuid, false)", [bad, U.plain.id], /Not allowed/);
    await denied(null, "select pagewright.billing_record_customer($1, $2::uuid, 'cus_t1', false)", [bad, U.plain.id], /Not allowed/);
    await denied(null, "select pagewright.billing_apply_subscription($1, $2::uuid, 'cus_t1', 'sub_t1', 'team', 'month', 'active', null::timestamptz, false, false, false, 9)", [bad, U.plain.id], /Not allowed/);
    await denied('plain', "select pagewright.billing_apply_subscription('', $1::uuid, 'cus_t1', 'sub_t1', 'team', 'month', 'active', null::timestamptz, false, false, false, 9)", [U.plain.id], /Not allowed/);
    await denied(null, 'select pagewright.billing_status()', [], /permission denied/);
    await denied('plain', "update pagewright.profiles set plan = 'team' where id = $1", [U.plain.id], /permission denied/);
    await denied('plain', 'update pagewright.teams set seat_limit = 25', [], /permission denied/);
    await denied('plain', 'insert into pagewright.subscriptions (owner, stripe_customer_id, seats) values ($1, \'cus_zz\', 25)', [U.plain.id], /permission denied/);
    eq(await prof(), 'free', 'plan unchanged');
  });

  await test('a team subscription sets plan team and the seats; a new team starts with them', async () => {
    await as(null, "select pagewright.billing_record_customer($1, $2::uuid, 'cus_t1', false)", [fnSecret, U.plain.id]);
    eq((await val(null, 'select pagewright.billing_get($1, $2::uuid, false)', [fnSecret, U.plain.id])).seats, null);
    await apply(fnSecret, { seats: 7 });
    eq(await prof(), 'team');
    eq(await subSeats(), 7);
    eq((await val(null, 'select pagewright.billing_get($1, $2::uuid, false)', [fnSecret, U.plain.id])).seats, 7);
    const t = await val('plain', "select pagewright.create_team('plain_co', 'Plain Co')");
    ok(t.team_id, 'team created');
    eq(await limit(), 7, 'new team seat_limit');
    // The owner sees the seats on the Plan page, still without any Stripe id.
    const st = await val('plain', 'select pagewright.billing_status()');
    eq([st.plan, st.seats, st.seats_used], ['team', 7, 1]);
    // Seats out of range or missing are clamped / defaulted.
    await apply(fnSecret, { seats: 99 });
    eq(await limit(), 25, 'clamped to 25');
    await apply(fnSecret, { seats: null });
    eq(await limit(), 5, 'default 5');
    await apply(fnSecret, { seats: 7 });
    eq(await limit(), 7);
  });

  await test('a seat decrease is clamped to the members and invitations already there', async () => {
    await as('plain', "select pagewright.invite_member('viewer_h', 'viewer')");
    await as('plain', "select pagewright.invite_member('ed2_h', 'editor')");
    eq((await val(null, 'select pagewright.billing_team_usage($1, $2::uuid, false)', [fnSecret, U.plain.id])).used, 3);
    // Stripe says 2 seats while 1 member and 2 invitations exist: the limit is exactly 2, nobody is removed,
    // and nobody new can be invited until the team is under it.
    await apply(fnSecret, { seats: 2 });
    eq(await limit(), 2, 'seat_limit is exactly what is paid for');
    eq(await subSeats(), 2);
    eq(await val('plain', 'select count(*)::int from pagewright.team_invites'), 2, 'invitations untouched');
    await denied('plain', "select pagewright.invite_member('outsider_h', 'viewer')", [], /seats are used/);
    await apply(fnSecret, { seats: 12 });
    eq(await limit(), 12, 'raised');
  });

  await test('a non-team plan leaves seat_limit alone; ending the plan moves back to free', async () => {
    await apply(fnSecret, { plan: 'starter', interval: 'year', seats: 20 });
    eq(await prof(), 'starter');
    eq(await limit(), 12, 'seat_limit untouched');
    eq(await subSeats(), null, 'seats cleared for non-team');
    await apply(fnSecret, { plan: 'team', seats: 9 });
    eq(await limit(), 9, 'team again');
    await apply(fnSecret, { status: 'canceled', plan: null, seats: null });
    eq(await prof(), 'free');
    eq(await limit(), 9, 'seat_limit untouched when the plan ends');
    // A late event cannot bring a canceled subscription back.
    await apply(fnSecret, { seats: 25 });
    eq(await prof(), 'free');
  });
  await test('billing_reserve_seats: refuses below used and without the secret; lowers the limit on a decrease only', async () => {
    const reserve = (secret, want) => val(null, 'select pagewright.billing_reserve_seats($1, $2::uuid, false, $3::int)', [secret, U.plain.id, want]);
    await denied(null, "select pagewright.billing_reserve_seats($1, $2::uuid, false, 6)", ['y'.repeat(40), U.plain.id], /Not allowed/);
    await denied(null, "select pagewright.billing_restore_seats($1, $2::uuid, false, 6)", ['y'.repeat(40), U.plain.id], /Not allowed/);
    // sub_t1 ended in the test above; a new subscription takes over.
    await apply(fnSecret, { sub: 'sub_t2', seats: 12 });
    eq(await prof(), 'team');
    eq(await limit(), 12);
    let r = await reserve(fnSecret, 2);
    eq([r.ok, r.used], [false, 3], 'below 1 member + 2 invitations is refused');
    eq(await limit(), 12, 'a refusal changes nothing');
    r = await reserve(fnSecret, 20);
    eq([r.ok, r.previous], [true, 12]);
    eq(await limit(), 12, 'an increase is left for the webhook');
    r = await reserve(fnSecret, 6);
    eq([r.ok, r.previous], [true, 12]);
    eq(await limit(), 6, 'a decrease lowers the limit at once');
    await as(null, 'select pagewright.billing_restore_seats($1, $2::uuid, false, 12)', [fnSecret, U.plain.id]);
    eq(await limit(), 12, 'restored after a failed Stripe change');
    await as(null, 'select pagewright.billing_restore_seats($1, $2::uuid, false, 3)', [fnSecret, U.plain.id]);
    eq(await limit(), 12, 'restore never lowers');
  });

  // ---------------------------------------------------------------- 0019: page text
  await test('0019 runs a second time (idempotent)', async () => {
    await db.exec(readFileSync(join(migDir, '0019_page_text.sql'), 'utf8'));
  });

  await test('page text: follows the book\'s visibility, and only its editors write it', async () => {
    const id = uuid(400);
    const path = (n) => `${U.outsider.id}/${id}/p-${n}.webp`;
    const T2 = "insert into pagewright.page_texts (publication_id, path, body, headings) values ($1, $2, $3, $4::jsonb)";
    const seen = (u) => val(u, 'select count(*)::int from pagewright.page_texts where publication_id = $1', [id]);
    await makePub('outsider', { id, owner: U.outsider.id, title: 'Text', status: 'draft' });
    for (const n of [1, 2, 3]) await as('outsider', "insert into pagewright.pages (publication_id, idx, type, path) values ($1, $2, 'image', $3)", [id, n, path(n)]);
    for (const n of [1, 2, 3]) await as('outsider', T2, [id, path(n), `words ${n}`, '[{"t":"Heading","d":0}]']);
    eq(await seen('outsider'), 3, 'owner reads a draft');
    eq(await seen(null), 0, 'a draft is hidden');
    await as('outsider', "update pagewright.publications set status = 'published' where id = $1", [id]);
    eq(await seen(null), 3, 'public');
    await denied('ed1', T2, [id, path(1), 'x', '[]'], /row-level security/);
    await denied(null, T2, [id, path(1), 'x', '[]'], /permission denied/);
    eq((await as('ed1', "update pagewright.page_texts set body = 'x' where publication_id = $1 returning path", [id])).rows.length, 0, 'foreign update');
    eq((await as('ed1', 'delete from pagewright.page_texts where publication_id = $1 returning path', [id])).rows.length, 0, 'foreign delete');
    await denied('outsider', T2, [id, path(9), 'x', '[]'], /row-level security/); // no such page
    await denied('outsider', T2, [id, 'a/b/c', 'x', '[]'], /page_texts_path_check|row-level security/);
    await denied('outsider', 'update pagewright.page_texts set body = $2 where publication_id = $1', [id, 'x'.repeat(20001)], /page_texts_body_check/);
    // "Bring in" a second time: the site upserts, and the new text must replace the old.
    const had = (await as('outsider', 'select path, body from pagewright.page_texts where publication_id = $1 limit 1', [id])).rows[0];
    const upsert = 'insert into pagewright.page_texts (publication_id, path, body, headings) values ($1, $2, $3, $4) on conflict (publication_id, path) do update set publication_id = excluded.publication_id, path = excluded.path, body = excluded.body, headings = excluded.headings';
    await as('outsider', upsert, [id, had.path, 'Read again', '[]']);
    eq((await as('outsider', 'select body from pagewright.page_texts where publication_id = $1 and path = $2', [id, had.path])).rows[0].body, 'Read again', 'upsert replaces');
    await as('outsider', upsert, [id, had.path, had.body, '[]']);
    // Unlisted and private.
    await root_('alter table pagewright.publications disable trigger publications_visibility_plan');
    await root_("update pagewright.publications set visibility = 'unlisted' where id = $1", [id]);
    eq(await seen(null), 0, 'unlisted without its id');
    await root_("select set_config('request.headers', $1, false)", [JSON.stringify({ 'x-pw-pub': id })]);
    eq(await seen(null), 3, 'unlisted with its id');
    await root_("update pagewright.publications set visibility = 'private' where id = $1", [id]);
    eq(await seen(null), 0, 'private');
    eq(await seen('outsider'), 3, 'private, owner');
    await root_("select set_config('request.headers', '{}', false)");
    await root_("update pagewright.publications set visibility = 'public' where id = $1", [id]);
    await root_('alter table pagewright.publications enable trigger publications_visibility_plan');
  });

  await test('page text of a book for sale: preview pages only, everything for a buyer', async () => {
    const id = uuid(400);
    const seen = async (u) => (await rows(u, 'select body from pagewright.page_texts where publication_id = $1 order by path', [id])).map((r) => r.body);
    await root_('alter table pagewright.publications disable trigger publications_sale_check');
    await root_('alter table pagewright.publications disable trigger publications_paid_plan');
    await root_('update pagewright.publications set price_cents = 500, preview_pages = 1 where id = $1', [id]);
    eq(await seen(null), ['words 1'], 'visitor');
    eq(await seen('plain'), ['words 1'], 'signed in, not bought');
    eq((await seen('outsider')).length, 3, 'publisher');
    await root_("insert into pagewright.purchases (publication_id, buyer, livemode, amount_cents, currency, fee_cents, status, stripe_session_id) values ($1, $2, pagewright.sales_live(), 500, 'usd', 25, 'paid', 'cs_text')", [id, U.plain.id]);
    eq((await seen('plain')).length, 3, 'buyer');
    await root_("update pagewright.purchases set status = 'refunded' where publication_id = $1", [id]);
    eq(await seen('plain'), ['words 1'], 'refunded');
    await root_('delete from pagewright.purchases where publication_id = $1', [id]);
    await root_('update pagewright.publications set price_cents = null where id = $1', [id]);
    await root_('alter table pagewright.publications enable trigger publications_sale_check');
    await root_('alter table pagewright.publications enable trigger publications_paid_plan');
  });

  await test('page text survives a reorder and goes with its page and its book', async () => {
    const id = uuid(400);
    const n = () => val('outsider', 'select count(*)::int from pagewright.page_texts where publication_id = $1', [id]);
    const old = (await rows('outsider', 'select id, path from pagewright.pages where publication_id = $1 order by idx', [id]));
    // As savePages does: insert the kept pages again in a new order, then delete the old rows.
    for (const [i, p] of [old[2], old[0]].entries()) await as('outsider', "insert into pagewright.pages (publication_id, idx, type, path) values ($1, $2, 'image', $3)", [id, 100 + i, p.path]);
    eq(await n(), 3);
    for (const p of old) await as('outsider', 'delete from pagewright.pages where id = $1', [p.id]);
    eq(await n(), 2, 'only the removed page lost its text');
    await as('outsider', 'delete from pagewright.publications where id = $1', [id]);
    eq(await root_('select count(*)::int as c from pagewright.page_texts').then((r) => r.rows[0].c), 0, 'gone with the book');
  });

  // ---------------------------------------------------------------- 0020: password-protected books
  for (const [k, n] of [['lockO', 21], ['lockE', 22], ['lockV', 23]]) {
    U[k] = { id: uuid(n), email: `${k}@x.test` };
    await root_('insert into auth.users (id, email) values ($1, $2)', [U[k].id, U[k].email]);
    await as(k, 'select pagewright.ensure_profile()');
  }
  const B = { a: uuid(500), b: uuid(501) };
  const file = (id, n = 1) => `${U.lockO.id}/${id}/p-${n}.webp`;
  const head = (h) => root_("select set_config('request.headers', $1, false)", [JSON.stringify(h)]);
  const asked = (id, key, more = {}) => head({ 'x-pw-pub': id, ...(key ? { 'x-pw-key': key } : {}), ...more });
  const unlock = async (id, pass, ip = '1.1.1.1', who = null) => {
    await head({ 'cf-connecting-ip': ip });
    return val(who, 'select pagewright.unlock_book($1, $2)', [id, pass]);
  };
  /** What a caller can open with the current headers: [book, pages, text, comments, files]. */
  const sees = async (who, id) => [
    await val(who, 'select count(*)::int from pagewright.publications where id = $1', [id]),
    await val(who, 'select count(*)::int from pagewright.pages where publication_id = $1', [id]),
    await val(who, 'select count(*)::int from pagewright.page_texts where publication_id = $1', [id]),
    await val(who, 'select count(*)::int from pagewright.comments where publication_id = $1', [id]),
    await val(who, "select count(*)::int from storage.objects where bucket_id = 'pagewright-private' and name like $1", [`%/${id}/%`]),
  ];
  const NONE = [0, 0, 0, 0, 0]; const ALL = [1, 1, 1, 1, 1];

  await test('0020 runs a second time (idempotent)', async () => {
    await db.exec(readFileSync(join(migDir, '0020_book_passwords.sql'), 'utf8'));
  });

  await test('password: needs Pro or Team, and only the publisher sets it', async () => {
    await root_("update pagewright.profiles set plan = 'pro' where id = $1", [U.lockO.id]);
    for (const id of [B.a, B.b]) {
      await makePub('lockO', { id, owner: U.lockO.id, title: 'Locked', visibility: 'password' });
      await addPage('lockO', id, file(id));
      await as('lockO', 'insert into pagewright.page_texts (publication_id, path, body) values ($1, $2, $3)', [id, file(id), 'secret words']);
      await as('lockO', 'insert into pagewright.comments (publication_id, body) values ($1, $2)', [id, 'hello']);
      await putObject('lockO', PRIV, file(id));
      await head({ 'x-pw-pub': id });
      eq(await sees(null, id), NONE, 'no password set yet: closed');
      await head({});
      await as('lockO', 'select pagewright.set_book_password($1, $2)', [id, `right password ${id.slice(-1)}`]);
    }
    for (const u of ['plain', null]) await denied(u, 'select pagewright.set_book_password($1, $2)', [B.a, 'another password'], /42501/);
    await denied('lockO', 'select pagewright.set_book_password($1, $2)', [B.a, '  short  '], /at least 8/);
    await denied('lockO', 'select pagewright.set_book_password($1, $2)', [B.a, 'x'.repeat(73)], /too long/);
    const free = uuid(502);
    await root_("update pagewright.profiles set plan = 'free' where id = $1", [U.plain.id]);
    await denied('plain', "insert into pagewright.publications (id, owner, kind, title, page_count, status, visibility) values ($1, $2, 'book', 'x', 1, 'draft', 'password')", [free, U.plain.id], /Pro plan/);
    await makePub('plain', { id: free, owner: U.plain.id });
    await denied('plain', 'select pagewright.set_book_password($1, $2)', [free, 'long enough'], /Pro plan/);
    await denied('plain', "update pagewright.publications set visibility = 'password' where id = $1", [free], /Pro plan/);
  });

  await test('password: closed without the key, whoever asks; the secrets are unreadable', async () => {
    const wrong = 'a'.repeat(64);
    for (const who of [null, 'plain']) {
      for (const h of [{}, { 'x-pw-pub': B.a }, { 'x-pw-pub': B.a, 'x-pw-key': wrong }, { 'x-pw-pub': B.a, 'x-pw-key': '' }, { 'x-pw-pub': B.a, 'x-pw-key': "' or 1=1" }]) {
        await head(h);
        eq(await sees(who, B.a), NONE, `${who} ${JSON.stringify(h)}`);
      }
      await denied(who, 'select * from pagewright.book_locks', [], /permission denied/);
      await denied(who, 'select * from pagewright.unlock_tries', [], /permission denied/);
      await denied(who, 'insert into pagewright.book_locks (publication_id, hash, key) values ($1, $2, $2)', [B.a, wrong], /permission denied/);
    }
    await head({});
    eq(await val(null, 'select pagewright.locked_book($1)', [B.a]).then((x) => Object.keys(x).sort()), ['publisher', 'title']);
    eq(await val(null, 'select pagewright.locked_book($1)', [uuid(502)]), null, 'not for other books');
    eq(await sees('lockO', B.a), ALL, 'the publisher needs no password');
  });

  await test('password: the right one opens that book only', async () => {
    eq((await unlock(B.a, 'wrong password')).ok, false);
    const got = await unlock(B.a, '  right password 0 ');
    ok(got.ok && /^[0-9a-f]{64}$/.test(got.key), 'unlocks, spaces around it ignored');
    for (const who of [null, 'plain']) { await asked(B.a, got.key); eq(await sees(who, B.a), ALL, `${who} open`); eq(await sees(who, B.b), NONE, 'not the other book'); }
    await asked(B.b, got.key); eq(await sees(null, B.b), NONE, 'key of A for B'); eq(await sees(null, B.a), NONE, 'asking for B does not open A');
    await asked(B.a, got.key);
    await as('plain', 'insert into pagewright.comments (publication_id, body) values ($1, $2)', [B.a, 'hi']);
    await denied('plain', 'insert into pagewright.comments (publication_id, body) values ($1, $2)', [B.b, 'hi'], /row-level security/);
    await as('plain', 'delete from pagewright.comments where publication_id = $1 and author = $2', [B.a, U.plain.id]);
    for (const q of ["update pagewright.publications set title = 'x' where id = $1", "update pagewright.pages set path = 'x' where publication_id = $1", 'delete from pagewright.pages where publication_id = $1']) eq((await as('plain', `${q} returning 1`, [B.a])).rows.length, 0, 'reading only');
    eq((await as('plain', "delete from storage.objects where name like $1 returning 1", [`%/${B.a}/%`])).rows.length, 0, 'files: reading only');
    // Never listed: neither with the key for another book, nor in a listing without one.
    await head({}); eq(await val(null, "select count(*)::int from pagewright.publications where visibility = 'password'"), 0, 'not listed');
    // A draft or a private book does not open with an old key.
    for (const set of ["status = 'draft'", "visibility = 'private'"]) {
      await root_('begin'); await root_(`update pagewright.publications set ${set} where id = $1`, [B.a]);
      await asked(B.a, got.key); eq(await sees(null, B.a), NONE, set); await root_('rollback');
    }
  });

  await test('password: a new one shuts out the old, and leaving "password" forgets it', async () => {
    const old = (await unlock(B.a, 'right password 0')).key;
    await head({}); await as('lockO', 'select pagewright.set_book_password($1, $2)', [B.a, 'brand new caf\u00e9']);
    await asked(B.a, old); eq(await sees(null, B.a), NONE, 'old key');
    eq((await unlock(B.a, 'right password 0')).ok, false, 'old password');
    const now = await unlock(B.a, 'brand new cafe\u0301'); ok(now.ok, 'accents written another way');
    await as('lockO', "update pagewright.publications set visibility = 'unlisted' where id = $1", [B.a]);
    await asked(B.a); eq((await sees(null, B.a)).slice(0, 4), [1, 1, 1, 1], 'unlisted now'); eq((await sees(null, B.a))[4], 0, 'locked files do not open for unlisted');
    await as('lockO', "update pagewright.publications set visibility = 'password' where id = $1", [B.a]);
    await asked(B.a, now.key); eq(await sees(null, B.a), NONE, 'locked again, no password yet');
    eq((await unlock(B.a, 'brand new caf\u00e9')).ok, false);
    // After a downgrade the book stays locked, and its password can still be changed.
    await head({}); await as('lockO', 'select pagewright.set_book_password($1, $2)', [B.a, 'right password 0']);
    await root_("update pagewright.profiles set plan = 'free' where id = $1", [U.lockO.id]);
    await as('lockO', 'select pagewright.set_book_password($1, $2)', [B.a, 'right password 0']);
    await root_("update pagewright.profiles set plan = 'pro' where id = $1", [U.lockO.id]);
    ok((await unlock(B.a, 'right password 0')).ok);
  });

  await test('password: guessing is limited per visitor, without shutting others out', async () => {
    for (let i = 0; i < 20; i++) ok((await unlock(B.b, 'right password 1', '9.9.9.9')).ok, 'right ones are not counted');
    let r;
    for (let i = 0; i < 10; i++) { r = await unlock(B.b, `guess number ${i}`, '6.6.6.6'); eq([r.ok, r.wait], [false, null], `try ${i + 1}`); }
    r = await unlock(B.b, 'right password 1', '6.6.6.6');
    ok(!r.ok && r.wait >= 1 && r.wait <= 15 && !r.key, 'the 11th try waits, even when right');
    ok((await unlock(B.b, 'right password 1', '7.7.7.7')).ok, 'someone else can still open it');
    ok((await unlock(B.a, 'right password 0', '6.6.6.6')).ok, 'other books are not affected');
    await root_("update pagewright.unlock_tries set n = 500 where publication_id = $1 and who = '*'", [B.b]);
    r = await unlock(B.b, 'right password 1', '8.8.8.8'); ok(!r.ok && r.wait >= 1 && r.wait <= 60, 'limit for the whole book');
    ok(!JSON.stringify((await root_('select * from pagewright.unlock_tries')).rows).includes('6.6.6.6'), 'no address is stored');
    await head({}); await as('lockO', 'select pagewright.set_book_password($1, $2)', [B.b, 'right password 1']);
    ok((await unlock(B.b, 'right password 1', '6.6.6.6')).ok, 'a new password starts afresh');
  });

  await test('password: one IPv6 connection counts as one visitor; views need the key', async () => {
    let r;
    for (let i = 0; i < 12; i++) r = await unlock(B.a, `guess number ${i}`, `2001:db8:1:${i + 1}::${i + 1}`);
    ok(!r.ok && r.wait >= 1, 'new addresses in the same /56 do not help');
    ok((await unlock(B.a, 'right password 0', '2001:db8:1:100::1')).ok, 'the network next door is free');
    for (let i = 0; i < 11; i++) r = await unlock(B.a, `guess number ${i}`, '::ffff:5.5.5.5');
    ok(!r.ok && r.wait >= 1 && !(await unlock(B.a, 'right password 0', '::ffff:5.5.5.5')).ok);
    const open_ = await unlock(B.a, 'right password 0', '::ffff:5.5.5.6'); ok(open_.ok, 'IPv4 written as IPv6 stays apart');
    ok((await unlock(B.a, 'right password 0', 'not an address')).ok);
    const views = () => root_('select views::int as v from pagewright.publications where id = $1', [B.a]).then((x) => x.rows[0].v);
    const reads = () => root_('select count(*)::int as v from pagewright.reading_sessions where publication_id = $1', [B.a]).then((x) => x.rows[0].v);
    const v0 = await views();
    await asked(B.a); eq(await val(null, 'select pagewright.increment_views($1)', [B.a]) ?? null, null, 'no key, no count');
    await as(null, 'select pagewright.record_reading($1, $2, $3)', [uuid(900), B.a, [1]]);
    eq([await views(), await reads()], [v0, 0]);
    await asked(B.a, open_.key); await val(null, 'select pagewright.increment_views($1)', [B.a]);
    await as(null, 'select pagewright.record_reading($1, $2, $3)', [uuid(900), B.a, [1]]);
    eq([await views(), await reads()], [v0 + 1, 1]);
    await root_('delete from pagewright.reading_sessions where publication_id = $1', [B.a]);
  });

  await test('password: a team editor can set it, a viewer cannot; a deleted book leaves nothing', async () => {
    await root_("update pagewright.profiles set plan = 'team' where id = $1", [U.lockO.id]);
    await head({});
    await as('lockO', "select pagewright.create_team('locks', 'Locks')");
    const team = (await root_("select id from pagewright.teams where handle = 'locks'")).rows[0].id;
    for (const [u, role] of [['lockE', 'editor'], ['lockV', 'viewer']]) await root_('insert into pagewright.team_members (team_id, user_id, role) values ($1, $2, $3) on conflict (team_id, user_id) do update set role = excluded.role', [team, U[u].id, role]);
    await root_('update pagewright.publications set team_id = $1 where id = $2', [team, B.b]);
    await as('lockE', 'select pagewright.set_book_password($1, $2)', [B.b, 'from the editor']);
    await denied('lockV', 'select pagewright.set_book_password($1, $2)', [B.b, 'from the viewer'], /42501/);
    eq(await sees('lockV', B.b), ALL, 'members need no password');
    ok((await unlock(B.b, 'from the editor')).ok);
    await head({}); for (const id of [B.a, B.b]) await as('lockO', 'delete from pagewright.publications where id = $1', [id]);
    eq((await root_('select (select count(*) from pagewright.book_locks)::int + (select count(*) from pagewright.unlock_tries)::int as c')).rows[0].c, 0);
  });

  // ---------------------------------------------------------------- 0021 link clicks
  await test('0021 runs a second time (idempotent)', async () => {
    await db.exec(readFileSync(join(migDir, '0021_link_clicks.sql'), 'utf8'));
  });
  const L = { pub: uuid(700), team: uuid(701), lock: uuid(702) };
  const SHOP = 'https://shop.example/mug'; const MAIL = 'mailto:hi@shop.example';
  const box = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
  const linked = async (user, id, extra) => {
    await makePub(user, { id, owner: U.lockO.id, title: 'Links', ...extra });
    for (const [i, links] of [[0, [{ ...box, url: SHOP }, { ...box, page: 2 }]], [1, [{ ...box, url: SHOP }, { ...box, url: MAIL }]]]) {
      await as(user, 'insert into pagewright.pages (publication_id, idx, type, path, width, height, links) values ($1, $2, $3, $4, 10, 10, $5)', [id, i, 'image', `p${i}`, JSON.stringify(links)]);
    }
  };
  const click = (who, sid, id, page, url, pages = [page]) => as(who, 'select pagewright.record_click($1, $2, $3, $4, $5)', [sid, id, pages, page, url]);
  const clicksOf = async (id) => (await root_('select count(*)::int as c from pagewright.link_clicks where publication_id = $1', [id])).rows[0].c;

  await test('link clicks: counted once per visit and link, with the visit itself', async () => {
    await head({});
    await root_("update pagewright.profiles set plan = 'pro' where id = $1", [U.lockO.id]);
    await linked('lockO', L.pub);
    const [a, b, c] = [uuid(710), uuid(711), uuid(712)];
    await click(null, a, L.pub, 1, SHOP); await click(null, a, L.pub, 1, SHOP);
    await click(null, a, L.pub, 2, SHOP); await click('plain', b, L.pub, 1, SHOP);
    await as(null, 'select pagewright.record_reading($1, $2, $3)', [c, L.pub, [1, 2]]);
    const s = await val('lockO', 'select pagewright.link_stats($1, 30)', [L.pub]);
    eq(Number(s.clicked), 2);
    eq(s.links.map((l) => [l.page, l.url, l.readers]), [[1, SHOP, 2], [2, SHOP, 1]]);
    const g = await val('lockO', 'select pagewright.get_stats($1, 30)', [L.pub]);
    eq([Number(g.readers), g.by_page.map((x) => Number(x.readers))], [3, [3, 2]], 'a click counts as reading its page');
  });

  await test('link clicks: made-up links, the publisher, private books and other sessions are ignored', async () => {
    const n = await clicksOf(L.pub);
    await click(null, uuid(713), L.pub, 1, 'https://evil.example/'); await click(null, uuid(713), L.pub, 1, MAIL);
    await click(null, uuid(713), L.pub, 1, null); await click(null, uuid(713), L.pub, 99, SHOP); await click(null, uuid(713), L.pub, 1, 'x'.repeat(501));
    await click('lockO', uuid(714), L.pub, 1, SHOP);
    await click(null, uuid(710), uuid(799), 1, SHOP);
    eq(await clicksOf(L.pub), n);
    await linked('lockO', L.team); // borrowing a visit of another book
    await click(null, uuid(710), L.team, 1, SHOP); eq(await clicksOf(L.team), 0);
    await root_("update pagewright.publications set visibility = 'private' where id = $1", [L.pub]);
    await click(null, uuid(712), L.pub, 1, SHOP); eq(await clicksOf(L.pub), n, 'private');
    await root_("update pagewright.publications set visibility = 'public' where id = $1", [L.pub]);
    for (const who of [null, 'plain', 'lockO']) {
      await denied(who, 'select * from pagewright.link_clicks', [], /permission denied/);
      await denied(who, "insert into pagewright.link_clicks (session_id, publication_id, page, url) values ($1, $2, 1, 'x')", [uuid(712), L.pub], /permission denied/);
    }
  });

  await test('link clicks: still counted after an edit renumbers the pages', async () => {
    const n = await clicksOf(L.pub);
    await root_('update pagewright.pages set idx = idx * 5 + 300001 where publication_id = $1', [L.pub]);
    await click(null, uuid(718), L.pub, 2, MAIL); eq(await clicksOf(L.pub), n + 1);
    await click(null, uuid(718), L.pub, 1, MAIL); eq(await clicksOf(L.pub), n + 1, 'the link is not on page 1');
  });

  await test('link clicks: a password book counts only with its key', async () => {
    await linked('lockO', L.lock, { visibility: 'password' });
    await as('lockO', 'select pagewright.set_book_password($1, $2)', [L.lock, 'link password']);
    await click(null, uuid(715), L.lock, 1, SHOP); eq(await clicksOf(L.lock), 0);
    await head({ 'cf-connecting-ip': '9.9.9.9' });
    const { key } = await val(null, 'select pagewright.unlock_book($1, $2)', [L.lock, 'link password']);
    await head({ 'x-pw-pub': L.lock, 'x-pw-key': key });
    await click(null, uuid(715), L.lock, 1, SHOP); eq(await clicksOf(L.lock), 1);
    await head({});
    await click(null, uuid(715), L.lock, 2, MAIL); eq(await clicksOf(L.lock), 1, 'the open visit does not help without the key');
  });

  await test('link clicks: only the publisher on Pro or Team, or the team, sees them; deleting clears them', async () => {
    const ask = 'select pagewright.link_stats($1, 30)';
    await denied(null, ask, [L.pub], /permission denied/);
    await denied('plain', ask, [L.pub], /not yours/);
    await denied('lockO', ask, [uuid(799)], /not yours/);
    for (const plan of ['free', 'starter']) {
      await root_('update pagewright.profiles set plan = $2 where id = $1', [U.lockO.id, plan]);
      await denied('lockO', ask, [L.pub], /Pro plan/);
    }
    await root_("update pagewright.profiles set plan = 'team' where id = $1", [U.lockO.id]);
    const team = (await root_("select id from pagewright.teams where handle = 'locks'")).rows[0].id;
    await root_('update pagewright.publications set team_id = $1 where id = $2', [team, L.team]);
    await click(null, uuid(716), L.team, 2, MAIL); await click('lockV', uuid(717), L.team, 2, MAIL);
    for (const who of ['lockO', 'lockE', 'lockV']) eq(Number((await val(who, ask, [L.team])).clicked), 1, `${who}, own visits left out`);
    await denied('plain', ask, [L.team], /not yours/);
    await denied('lockV', ask, [L.pub], /not yours/);
    await root_('delete from pagewright.publications where id = any($1)', [[L.pub, L.team, L.lock]]);
    eq((await root_('select count(*)::int as c from pagewright.link_clicks')).rows[0].c, 0);
  });

  await test('paid features: a new price needs Pro; books already for sale keep selling and can go free', async () => {
    const id = uuid(900);
    const plan = (p) => root_('update pagewright.profiles set plan = $2 where id = $1', [U.lockO.id, p]);
    await plan('pro');
    await root_("insert into pagewright.publications (id, owner, kind, title, page_count, status) values ($1, $2, 'book', 'Priced', 2, 'published')", [id, U.lockO.id]);
    const price = (c, cur = 'usd') => as('lockO', 'update pagewright.publications set price_cents = $2, currency = $3 where id = $1', [id, c, cur]);
    for (const p of ['free', 'starter']) { await plan(p); await denied('lockO', 'update pagewright.publications set price_cents = 500 where id = $1', [id], /comes with the Pro plan/); }
    await plan('pro');
    await denied('lockO', 'update pagewright.publications set price_cents = 500 where id = $1', [id], /Connect Stripe/); // the plan is fine, Stripe is next
    await root_("insert into pagewright.seller_accounts (owner, stripe_account_id, charges_enabled, livemode) values ($1, 'acct_t', true, pagewright.sales_live())", [U.lockO.id]);
    await price(500);
    await plan('free');
    await denied('lockO', 'update pagewright.publications set price_cents = 900 where id = $1', [id], /comes with the Pro plan/);
    await denied('lockO', "update pagewright.publications set currency = 'eur' where id = $1", [id], /comes with the Pro plan/);
    await as('lockO', "update pagewright.publications set title = 'Still for sale' where id = $1", [id]);
    eq((await root_('select price_cents from pagewright.publications where id = $1', [id])).rows[0].price_cents, 500);
    await price(null);
    await denied('lockO', 'update pagewright.publications set price_cents = 500 where id = $1', [id], /comes with the Pro plan/);
  });

  await test('paid features: new video needs Starter; a video already in a book survives an edit', async () => {
    const id = uuid(901);
    const plan = (p) => root_('update pagewright.profiles set plan = $2 where id = $1', [U.lockO.id, p]);
    const pub = "insert into pagewright.publications (id, owner, kind, title, page_count, status) values ($1, $2, $3, 't', 1, 'draft')";
    const page = 'insert into pagewright.pages (publication_id, idx, type, path) values ($1, $2, $3, $4)';
    await plan('free');
    await denied('lockO', pub, [uuid(902), U.lockO.id, 'video'], /Starter plan/);
    await as('lockO', pub, [id, U.lockO.id, 'book']);
    await denied('lockO', page, [id, 0, 'video', 'a.mp4'], /Starter plan/);
    await denied('lockO', "update pagewright.publications set kind = 'video' where id = $1", [id], /Starter plan/);
    await as('lockO', page, [id, 0, 'image', 'a.webp']);
    await denied('lockO', "update pagewright.pages set type = 'video' where publication_id = $1", [id], /Starter plan/);
    await plan('starter');
    await as('lockO', page, [id, 1, 'video', 'a.mp4']);
    await as('lockO', pub, [uuid(902), U.lockO.id, 'video']);
    await plan('free');
    await as('lockO', page, [id, 5, 'video', 'a.mp4']);
    await denied('lockO', page, [id, 6, 'video', 'b.mp4'], /Starter plan/);
    await denied('lockO', "update pagewright.pages set path = 'b.mp4' where publication_id = $1 and type = 'video'", [id], /Starter plan/);
    await as('lockO', "update pagewright.publications set status = 'published' where id = any($1)", [[id, uuid(902)]]);
  });

  // ---------------------------------------------------------------- 0023 link safety
  const sec = (await root_("select value from pagewright.app_secrets where name = 'functions'")).rows[0].value;
  const W = { pub: uuid(950), priv: uuid(951), lock: uuid(952) };
  const WORSE = 'https://worse.example/'; const [GOOD, EVIL, NEWEST] = ['https://good.example/a', 'https://evil.example/x', 'https://late.example/'];
  const host = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
  const look = async (uid, urls, pub = null, owner = null, s = sec) => Object.fromEntries((await val(null, 'select pagewright.link_lookup($1, $2, $3, $4, $5)',
    [s, uid, JSON.stringify(urls.map((url) => ({ url, host: host(url) }))), pub, owner])).map((x) => [x.url, x.state]));
  const keep = (items) => as(null, 'select pagewright.link_save($1, $2)', [sec, JSON.stringify(items)]);
  const soon = () => new Date(Date.now() + 36e5).toISOString();
  const linksOf = async (id, idx) => (await root_('select links from pagewright.pages where publication_id = $1 and idx = $2', [id, idx])).rows[0].links;

  await test('0023 runs a second time (idempotent)', async () => {
    await db.exec(readFileSync(join(migDir, '0023_link_safety.sql'), 'utf8'));
  });
  await test('link safety: only the function may ask or save, and tables are closed', async () => {
    await denied(null, 'select pagewright.link_lookup($1, null, $2)', ['x'.repeat(40), '[]'], /Not allowed/);
    await denied('plain', 'select pagewright.link_save($1, $2)', ['', '[]'], /Not allowed/);
    for (const t of ['link_checks', 'link_blocks', 'link_check_days', 'link_reports', 'link_report_list']) {
      for (const who of [null, 'plain']) await denied(who, `select * from pagewright.${t}`, [], '42501');
    }
    for (const f of ["block_site('a.example')", "unblock_site('a.example')", "link_is_bad('x')", "link_shown('x', null, null)", "link_host('x')", "host_blocked('x')"]) await denied('plain', `select pagewright.${f}`, [], '42501');
  });
  await test('link safety: visitors only get answers about links they can see', async () => {
    await head({});
    await root_("update pagewright.profiles set plan = 'pro', socials = jsonb_build_object('website', $2::text) where id = $1", [U.lockO.id, NEWEST]);
    for (const [k, v] of [['pub', 'public'], ['priv', 'private']]) {
      await makePub('lockO', { id: W[k], owner: U.lockO.id, title: 'Safe', visibility: v });
      for (const i of [0, 1]) await as('lockO', 'insert into pagewright.pages (publication_id, idx, type, path, width, height, links) values ($1, $2, $3, $4, 10, 10, $5)', [W[k], i, 'image', `s${i}`, JSON.stringify([{ ...box, url: i ? EVIL : GOOD }, { ...box, page: 1 }])]);
    }
    eq(await look(null, [GOOD, 'https://else.example/'], W.pub), { [GOOD]: 'check', 'https://else.example/': 'unknown' });
    eq(await look(null, [GOOD], W.priv), { [GOOD]: 'unknown' });
    eq(await look(null, [GOOD]), { [GOOD]: 'unknown' });
    eq(await look(null, [NEWEST], null, U.lockO.id), { [NEWEST]: 'check' });
    eq(await look(U.plain.id, ['https://else.example/']), { 'https://else.example/': 'check' });
  });
  await test('link safety: answers are kept, run out, and a bad link cannot be added', async () => {
    await keep([{ url: GOOD, bad: false }, { url: EVIL, bad: true, threats: ['MALWARE'], expires: soon() }, { url: WORSE, bad: true, threats: ['MALWARE'], expires: soon() }]);
    eq(await look(null, [GOOD, EVIL], W.pub), { [GOOD]: 'ok', [EVIL]: 'bad' });
    const set = 'update pagewright.pages set links = $3 where publication_id = $1 and idx = $2';
    await denied('lockO', set, [W.pub, 0, JSON.stringify([{ ...box, url: EVIL }])], /may be unsafe/);
    await as('lockO', set, [W.pub, 1, JSON.stringify([{ ...box, x: 0.2, url: EVIL }])]); // was there already: moving it is fine
    await as('lockO', 'insert into pagewright.pages (publication_id, idx, type, path, width, height, links) values ($1, 7, $2, $3, 10, 10, $4)', [W.pub, 'image', 's7', JSON.stringify([{ ...box, page: 2 }, { ...box, url: EVIL }, { ...box, url: WORSE }, { ...box, url: GOOD }])]);
    eq((await linksOf(W.pub, 7)).map((a) => a.url || a.page), [2, EVIL, GOOD], 'a link the book had stays, a new one is left out');
    await denied('lockO', 'update pagewright.profiles set brand_back_url = $2 where id = $1', [U.lockO.id, EVIL], /may be unsafe/);
    await denied('lockO', 'update pagewright.profiles set socials = $2 where id = $1', [U.lockO.id, JSON.stringify({ website: EVIL })], /may be unsafe/);
    await root_("update pagewright.link_checks set expires_at = now() - interval '1 second'");
    eq(await look(null, [GOOD, EVIL], W.pub), { [GOOD]: 'check', [EVIL]: 'check' });
  });
  await test('link safety: a publisher back on Free can still save an edit, and keeps every link', async () => {
    await keep([{ url: EVIL, bad: true, threats: ['MALWARE'], expires: soon() }]);
    await root_("update pagewright.pages set links = $2 where publication_id = $1 and idx = 0", [W.priv, JSON.stringify([{ ...box, url: GOOD }])]);
    await root_("update pagewright.link_checks set expires_at = now() - interval '1 second'");
    await root_("update pagewright.pages set links = $2 where publication_id = $1 and idx = 1", [W.priv, JSON.stringify([{ ...box, url: EVIL }, { ...box, url: GOOD }])]);
    await keep([{ url: EVIL, bad: true, threats: ['MALWARE'], expires: soon() }]);
    await root_("update pagewright.profiles set plan = 'free' where id = $1", [U.lockO.id]);
    for (const i of [0, 1]) await as('lockO', "insert into pagewright.pages (publication_id, idx, type, path, width, height, links) select publication_id, idx + 100, type, path, width, height, links from pagewright.pages where publication_id = $1 and idx = $2", [W.priv, i]);
    eq((await linksOf(W.priv, 101)).map((a) => a.url), [EVIL, GOOD]);
    eq((await linksOf(W.priv, 100)).map((a) => a.url), [GOOD]);
    await root_("update pagewright.profiles set plan = 'pro' where id = $1", [U.lockO.id]);
  });
  await test('link safety: a site the owner blocks stays blocked, tricks with the address included', async () => {
    await root_("select pagewright.block_site('https://Evil.example/some/page')");
    const evil = ['https://evil.example/', 'https://a.b.evil.example/x', 'https://EVIL.example./', 'https://good.example@evil.example/', 'https://evil.example\\@good.example/', 'https://e%76il.example/', 'https://evil.example:8443/'];
    const fine = ['https://notevil.example/', 'https://good.example/?u=evil.example', 'https://good.example/@evil.example'];
    const got = await look(U.plain.id, [...evil, ...fine]);
    for (const u of evil) eq(got[u], 'blocked', u);
    for (const u of fine) ok(got[u] !== 'blocked', u);
    await root_("select pagewright.unblock_site('evil.example')");
    eq((await look(U.plain.id, [evil[1]]))[evil[1]], 'check');
    let err; try { await root_("select pagewright.block_site('com')"); } catch (e) { err = e; } ok(err, 'a whole ending cannot be blocked');
  });
  await test('link safety: daily limits hold', async () => {
    await root_('delete from pagewright.link_check_days');
    const many = (n, t) => Array.from({ length: n }, (_, i) => `https://${t}${i}.example/`);
    let checks = 0;
    for (let k = 0; k < 7; k++) checks += Object.values(await look(U.plain.id, many(50, `k${k}x`))).filter((s) => s === 'check').length;
    eq(checks, 300);
    await root_("update pagewright.link_check_days set n = 3000 where who = '*'");
    eq((await look(U.lockO.id, ['https://fresh.example/']))['https://fresh.example/'], 'unknown');
    await denied(null, 'select pagewright.link_lookup($1, null, $2)', [sec, JSON.stringify(many(51, 'q').map((url) => ({ url })))], /Too many/);
  });
  await test('link reports: one per person, link and day, only for links that are there', async () => {
    const report = (who, url, why = 'scam', pub = W.pub) => val(who, 'select pagewright.report_link($1, $2, $3)', [url, why, pub]);
    eq([await report(null, GOOD), await report(null, GOOD, 'virus'), await report(null, 'https://else.example/'), await report(null, GOOD, 'boo'), await report(null, GOOD, 'scam', W.priv)], [true, true, false, false, false]);
    const l = (await root_('select url, reports::int, reasons, publications, publishers, blocked from pagewright.link_report_list')).rows;
    eq(l.map((x) => [x.url, x.reports, x.reasons, x.publications, x.blocked]), [[GOOD, 1, 'scam', 'Safe', false]]);
    ok(!/\d+\.\d+/.test((await root_('select who from pagewright.link_reports')).rows[0].who), 'no address kept');
  });

  // ---------------------------------------------------------------- 0024 bigger files
  const MB = 1048576;
  const setPlan = (who, p) => root_('update pagewright.profiles set plan = $2 where id = $1', [U[who].id, p]);
  const put = (who, bucket, name, meta) => as(who, 'insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)', [bucket, name, JSON.stringify(meta)]);
  const refused = (who, bucket, name, meta) => denied(who, 'insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)', [bucket, name, JSON.stringify(meta)], /row-level security/);
  await test('0024 runs a second time, and both buckets take 250 MB', async () => {
    await db.exec(readFileSync(join(migDir, '0024_bigger_files.sql'), 'utf8'));
    eq((await root_("select id, file_size_limit::int as n from storage.buckets where id like 'pagewright-%' order by id")).rows, [{ id: MEDIA, n: 250 * MB }, { id: PRIV, n: 250 * MB }]);
    eq((await root_("select count(*)::int as n from pg_policies where policyname = 'pagewright_plan_file_size'")).rows[0].n, 1);
  });
  await test('bigger files: each plan has its size, in both buckets, before the upload starts', async () => {
    const book = uuid(910); let n = 0;
    const path = () => `${U.lockO.id}/${book}/big-${++n}.mp4`;
    for (const [plan, mb] of [['free', 50], ['starter', 100], ['pro', 250], ['team', 250]]) {
      await setPlan('lockO', plan);
      for (const bucket of [MEDIA, PRIV]) {
        await put('lockO', bucket, path(), { contentLength: mb * MB, mimetype: 'video/mp4' });
        await refused('lockO', bucket, path(), { contentLength: mb * MB + 1, mimetype: 'video/mp4' });
        await refused('lockO', bucket, path(), { size: mb * MB + 1 });
      }
    }
    await setPlan('lockO', 'free');
    await put('lockO', MEDIA, path(), { mimetype: 'image/webp' }); // no size given yet: storage asks again with the real one
    await refused('lockO', MEDIA, path(), { contentLength: 10, size: 60 * MB }); // the larger number counts
    await refused('lockO', MEDIA, path(), { contentLength: 'lots' }).catch(async () => { throw new Error('a size that is no number must be refused'); });
    await refused('lockO', MEDIA, path(), { contentLength: 1e30 });
    await refused('lockO', MEDIA, `not-an-id/x/a.mp4`, { contentLength: 60 * MB });
    await refused('ed1', MEDIA, path(), { contentLength: 60 * MB }); // someone else's folder
    await denied(null, 'select pagewright.upload_fits($1, $2)', ['x', '{}'], /permission denied/);
  });
  // Storage names each request in this setting; a pre-signed link reports the size of the request, not of the file.
  const during = async (operation, fn) => { await root_("select set_config('storage.operation', $1, false)", [operation]); try { await fn(); } finally { await root_("select set_config('storage.operation', '', false)"); } };
  await test('bigger files: no pre-signed upload links, which would skip the size check', async () => {
    await setPlan('lockO', 'pro');
    for (const bucket of [MEDIA, PRIV]) for (const meta of [{ contentLength: 2 }, {}]) {
      await during('storage.object.sign_upload_url', () => refused('lockO', bucket, `${U.lockO.id}/${uuid(910)}/signed.mp4`, meta));
    }
    await during('storage.object.upload', () => put('lockO', MEDIA, `${U.lockO.id}/${uuid(910)}/usual.mp4`, { contentLength: 200 * MB }));
    await during('storage.tus.upload.create', () => put('lockO', PRIV, `${U.lockO.id}/${uuid(910)}/pieces.mp4`, { contentLength: 200 * MB }));
  });
  await test('bigger files: other buckets are left alone', async () => {
    await root_("insert into storage.buckets (id, name) values ('other-app', 'other-app')");
    await db.exec("create policy other_app_insert on storage.objects for insert to authenticated with check (bucket_id = 'other-app')");
    await put('lockO', 'other-app', 'whatever/huge.bin', { contentLength: 4000 * MB });
    await during('storage.object.sign_upload_url', () => put('lockO', 'other-app', 'whatever/signed.bin', { contentLength: 2 }));
    await db.exec("drop policy other_app_insert on storage.objects; delete from storage.objects where bucket_id = 'other-app'; delete from storage.buckets where id = 'other-app'");
  });
  await test('bigger files: what is already there stays after moving to a smaller plan, and can still move', async () => {
    const book = uuid(911); const name = `${U.lockO.id}/${book}/p-1.mp4`;
    await setPlan('lockO', 'pro');
    await put('lockO', MEDIA, name, { contentLength: 200 * MB, size: 200 * MB });
    await as('lockO', "insert into pagewright.publications (id, owner, kind, title, page_count, status) values ($1, $2, 'book', 'Big', 1, 'draft')", [book, U.lockO.id]);
    const page = (idx, path, orig = null) => as('lockO', "insert into pagewright.pages (publication_id, idx, type, path, original_path) values ($1, $2, 'video', $3, $4)", [book, idx, path, orig]);
    await page(0, name);
    await as('lockO', 'update pagewright.publications set original_path = $2 where id = $1', [book, name]);
    await setPlan('lockO', 'free');
    await page(100000, name); // a new page order
    await as('lockO', "update pagewright.publications set title = 'Still big', original_path = original_path where id = $1", [book]);
    await refused('lockO', PRIV, name, { contentLength: 200 * MB }); // but not a second copy of it
    const moved = await as('lockO', 'update storage.objects set bucket_id = $1 where bucket_id = $2 and name = $3 returning name', [PRIV, MEDIA, name]);
    eq(moved.rows.length, 1, 'the file moves');
  });
  await test('bigger files: a file that slipped past the first check cannot be used in a book', async () => {
    const book = uuid(912); const at = (f) => `${U.lockO.id}/${book}/${f}`;
    await setPlan('lockO', 'starter');
    for (const [f, mb] of [['ok.mp4', 100], ['big.mp4', 120], ['cover.webp', 120], ['o.pdf', 120]]) await root_('insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)', [MEDIA, at(f), JSON.stringify({ size: mb * MB })]);
    await as('lockO', "insert into pagewright.publications (id, owner, kind, title, page_count, status) values ($1, $2, 'book', 'Slip', 1, 'draft')", [book, U.lockO.id]);
    const insert = "insert into pagewright.pages (publication_id, idx, type, path, poster_path, original_path) values ($1, $2, $3, $4, $5, $6)";
    await as('lockO', insert, [book, 0, 'video', at('ok.mp4'), null, null]);
    await denied('lockO', insert, [book, 1, 'video', at('big.mp4'), null, null], /larger than the plan allows \(100 MB\)/);
    await denied('lockO', insert, [book, 1, 'video', at('ok.mp4'), at('big.mp4'), null], /larger than the plan allows/);
    await denied('lockO', insert, [book, 1, 'image', at('p.webp'), null, at('o.pdf')], /larger than the plan allows/);
    await denied('lockO', 'update pagewright.pages set path = $2 where publication_id = $1', [book, at('big.mp4')], /larger than the plan allows/);
    await denied('lockO', 'update pagewright.publications set original_path = $2 where id = $1', [book, at('o.pdf')], /larger than the plan allows/);
    await denied('lockO', 'update pagewright.publications set cover_path = $2 where id = $1', [book, at('cover.webp')], /larger than the plan allows/);
    await setPlan('lockO', 'pro');
    await as('lockO', insert, [book, 1, 'video', at('big.mp4'), null, null]);
    await as('lockO', 'update pagewright.publications set original_path = $2 where id = $1', [book, at('o.pdf')]);
    await root_('delete from pagewright.publications where id = $1', [book]);
  });
  await test('bigger files: a team editor on Free gets the team size in team books only', async () => {
    const who = 'outsider';
    await setPlan('lockO', 'team');
    const team = (await root_('select id from pagewright.teams where owner = $1', [U.lockO.id])).rows[0].id;
    await root_("insert into pagewright.team_members (team_id, user_id, role) values ($1, $2, 'editor') on conflict do nothing", [team, U[who].id]);
    const t = { id: uuid(914), owner: U.lockO.id, user_id: U[who].id };
    await makePub(who, { id: t.id, owner: t.owner, team });
    const before = (await root_('select plan from pagewright.profiles where id = $1', [t.user_id])).rows[0].plan;
    await setPlan(who, 'free');
    await put(who, MEDIA, `${t.owner}/${t.id}/team-big.mp4`, { contentLength: 200 * MB });
    await refused(who, MEDIA, `${t.owner}/${t.id}/team-big-2.mp4`, { contentLength: 251 * MB });
    await refused(who, MEDIA, `${t.user_id}/${uuid(913)}/own-big.mp4`, { contentLength: 200 * MB });
    await setPlan('lockO', 'free'); // the team is paused with its owner's plan
    await refused(who, MEDIA, `${t.owner}/${t.id}/team-big-3.mp4`, { contentLength: 60 * MB });
    await setPlan(who, before);
  });
  // ---------------------------------------------------------------- 0025 the Free limit
  for (const [k, n] of [['cap', 60], ['cap2', 61]]) {
    U[k] = { id: uuid(n), email: `${k}@x.test` };
    await root_('insert into auth.users (id, email) values ($1, $2)', [U[k].id, U[k].email]);
    await as(k, 'select pagewright.ensure_profile()');
  }
  const FULL = /holds up to 5 publications/;
  const add = (who, n, status = 'published', extra = {}) => makePub(who, { id: uuid(n), owner: U[who].id, title: `B${n}`, status, ...extra });
  const addSql = "insert into pagewright.publications (id, owner, kind, title, page_count, status) values ($1, $2, 'book', 'More', 1, $3)";
  const have = async (who) => (await root_("select count(*)::int as n from pagewright.publications where owner = $1 and status = 'published'", [U[who].id])).rows[0].n;
  const drop = (who, n) => as(who, 'delete from pagewright.publications where id = $1', [uuid(n)]);
  await test('free limit: 0025 runs a second time and says it is ready', async () => {
    const out = await db.exec(readFileSync(join(migDir, '0025_free_book_limit.sql'), 'utf8'));
    eq(out[out.length - 1].rows, [{ result: 'ready, 5 publications on Free' }]);
  });
  await test('free limit: five fit, a sixth is refused before anything uploads, and deleting one makes room', async () => {
    for (let n = 1001; n <= 1005; n++) await add('cap', n);
    await denied('cap', addSql, [uuid(1006), U.cap.id, 'published'], FULL);
    await denied('cap', addSql, [uuid(1006), U.cap.id, 'draft'], FULL); // the site creates a draft first
    await drop('cap', 1005);
    await add('cap', 1006, 'draft');
    await as('cap', "update pagewright.publications set status = 'published' where id = $1", [uuid(1006)]);
    eq(await have('cap'), 5);
  });
  await test('free limit: unfinished drafts take no place, and cannot be published past the limit', async () => {
    await drop('cap', 1006);
    for (let n = 1010; n <= 1013; n++) await add('cap', n, 'draft');
    await denied('cap', "update pagewright.publications set status = 'published' where owner = $1 and status = 'draft'", [U.cap.id], FULL); // several in one go
    eq(await have('cap'), 4);
    await as('cap', "update pagewright.publications set status = 'published' where id = $1", [uuid(1010)]);
    await denied('cap', "update pagewright.publications set status = 'published' where id = $1", [uuid(1011)], FULL);
    await as('cap', "update pagewright.publications set title = 'Renamed draft' where id = $1", [uuid(1011)]);
    // Taking one down to make room does not let it come back up as a sixth.
    await as('cap', "update pagewright.publications set status = 'draft' where id = $1", [uuid(1010)]);
    await add('cap', 1014);
    await denied('cap', "update pagewright.publications set status = 'published' where id = $1", [uuid(1010)], FULL);
    eq(await have('cap'), 5);
  });
  await test('free limit: many rows in one request, and insert-or-update, do not slip past', async () => {
    await drop('cap', 1014); await drop('cap', 1004); // three left
    await denied('cap', "insert into pagewright.publications (id, owner, kind, title, page_count, status) select gen_random_uuid(), $1, 'book', 'Bulk', 1, 'published' from generate_series(1, 3)", [U.cap.id], FULL);
    eq(await have('cap'), 3);
    await as('cap', "insert into pagewright.publications (id, owner, kind, title, page_count, status) select gen_random_uuid(), $1, 'book', 'Bulk', 1, 'published' from generate_series(1, 2)", [U.cap.id]);
    await denied('cap', `${addSql} on conflict (id) do update set status = excluded.status`, [uuid(1011), U.cap.id, 'published'], FULL);
    eq(await have('cap'), 5);
  });
  await test('free limit: Starter, Pro and Team have none; after moving to Free everything stays and can be edited', async () => {
    let n = 1100;
    for (const plan of ['starter', 'pro', 'team']) { await setPlan('cap2', plan); for (let i = 0; i < 6; i++) await add('cap2', n++); }
    eq(await have('cap2'), 18);
    await setPlan('cap2', 'free');
    const r = await as('cap2', "update pagewright.publications set title = 'Edited', status = 'published', allow_share = false where owner = $1", [U.cap2.id]);
    eq(r.affectedRows, 18);
    await addPage('cap2', uuid(1100), `${U.cap2.id}/${uuid(1100)}/p-0001.webp`);
    await denied('cap2', addSql, [uuid(1200), U.cap2.id, 'draft'], FULL);
    for (let i = 1100; i < 1113; i++) await drop('cap2', i); // five left: still full
    await denied('cap2', addSql, [uuid(1200), U.cap2.id, 'draft'], FULL);
    await drop('cap2', 1113);
    await add('cap2', 1200);
    eq(await have('cap2'), 5);
  });
  await test('free limit: a full Free account can still add to a team it edits, and learns nothing about others', async () => {
    await setPlan('lockO', 'team');
    const team = (await root_('select id from pagewright.teams where owner = $1', [U.lockO.id])).rows[0].id;
    await root_("insert into pagewright.team_members (team_id, user_id, role) values ($1, $2, 'editor')", [team, U.cap.id]);
    await makePub('cap', { id: uuid(1300), owner: U.lockO.id, team });
    await denied('cap', addSql, [uuid(1301), U.cap.id, 'published'], FULL);
    await denied('cap', addSql, [uuid(1301), U.cap2.id, 'published'], /row-level security/); // cap2 is full too: not said
    await denied(null, addSql, [uuid(1301), U.cap.id, 'published'], /permission denied/);
    await denied('cap', 'select pagewright.check_free_book_limit()', [], /permission denied|trigger functions/);
  });
}

try { await main(); } catch (e) { console.error(e); results.push(['setup', false, e.message]); }
const failed = results.filter((r) => !r[1]);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed of ${results.length}.`);
process.exit(failed.length ? 1 : 0);
