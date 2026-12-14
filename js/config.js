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
export const SUPABASE_ANON_KEY = 'sb_publishable_bbX4kIuumpKW0OC87unH3Q_7uV1jTqN';

// Upload limits in cloud mode, in MB per file.
// PLAN_FILE_MB is what each plan is meant to allow. SERVER_MAX_FILE_MB is what the storage buckets
// really accept (50 MB on the Supabase free plan, set by file_size_limit in the migrations).
// fileLimitMb() is the smaller of the two: the number to show and to enforce. To offer more,
// raise the buckets (supabase/migrations/0014_file_limits.sql) and then SERVER_MAX_FILE_MB.
export const PLAN_FILE_MB = { free: 50, starter: 100, pro: 500, team: 500 };
export const SERVER_MAX_FILE_MB = 50;
export const fileLimitMb = (plan) => Math.min(PLAN_FILE_MB[plan] ?? PLAN_FILE_MB.free, SERVER_MAX_FILE_MB);

// The most any plan can upload today, in bytes.
export const MAX_FILE_BYTES = SERVER_MAX_FILE_MB * 1024 * 1024;

// Largest file accepted in local-only mode (it stays in this browser's storage).
export const MAX_LOCAL_FILE_BYTES = 150 * 1024 * 1024;

// Database schema that holds Pagewright's tables. Pagewright keeps everything in its own
// schema so it can share a Supabase project with another app. Add this schema to
// Project Settings > API (Data API) > Exposed schemas.
export const SUPABASE_SCHEMA = 'pagewright';

// Storage bucket created by the migration.
export const SUPABASE_BUCKET = 'pagewright-media';
