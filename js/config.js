// Pagewright configuration.
//
// Leave SUPABASE_URL and SUPABASE_ANON_KEY empty to run in local-only mode: publications are
// stored in this browser (IndexedDB) and share links only work on the same device.
//
// Fill both in to switch on cloud mode (sign-in, public share and embed links). Copy them from
// your Supabase project: Project Settings > API (or Data API). See SETUP-SUPABASE.md.
//
// The anon (public) key is designed to be visible in browser code; Row Level Security in
// supabase/migrations/0001_init.sql decides what it can do. Never put a service_role or
// secret key in this file.

export const SUPABASE_URL = 'https://lylnqnxtxrsxdeoezpji.supabase.co';
// Large uploads go here first: Supabase's direct storage address is faster than SUPABASE_URL for them.
export const STORAGE_URL = SUPABASE_URL.replace('.supabase.co', '.storage.supabase.co');
export const SUPABASE_ANON_KEY = 'sb_publishable_bbX4kIuumpKW0OC87unH3Q_7uV1jTqN';

// Upload limits in cloud mode, in MB per file.
// PLAN_FILE_MB is what each plan allows; supabase/migrations/0024_bigger_files.sql holds the same
// numbers and enforces them. SERVER_MAX_FILE_MB is what the storage buckets accept (also set there).
// fileLimitMb() is the smaller of the two: the number to show and to check in the browser.
// On a free Supabase plan, where storage stops at 50 MB, set SERVER_MAX_FILE_MB to 50.
export const PLAN_FILE_MB = { free: 50, starter: 100, pro: 250, team: 250 };
export const SERVER_MAX_FILE_MB = 250;
export const fileLimitMb = (plan) => Math.min(PLAN_FILE_MB[plan] ?? PLAN_FILE_MB.free, SERVER_MAX_FILE_MB);

// How many published publications a Free account holds at a time. The other plans have no limit.
// supabase/migrations/0025_free_book_limit.sql holds the same number and enforces it: change both.
export const FREE_BOOKS = 5;

// Largest file accepted in local-only mode (it stays in this browser's storage).
export const MAX_LOCAL_FILE_BYTES = 150 * 1024 * 1024;

// Database schema that holds Pagewright's tables. Pagewright keeps everything in its own
// schema so it can share a Supabase project with another app. Add this schema to
// Project Settings > API (Data API) > Exposed schemas.
export const SUPABASE_SCHEMA = 'pagewright';

// Storage bucket created by the migration.
export const SUPABASE_BUCKET = 'pagewright-media';
