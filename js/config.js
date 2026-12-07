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

export const SUPABASE_URL = 'https://uiizhptirvkfetqqdpfu.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_ix065WHZc31Z7cocdz1mYw_zSFJyTTa';

// Largest single file the browser will upload in cloud mode. 50 MB is the Supabase free-tier
// per-file limit and matches the "media" bucket's file_size_limit in the migration.
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

// Largest file accepted in local-only mode (it stays in this browser's storage).
export const MAX_LOCAL_FILE_BYTES = 150 * 1024 * 1024;

// Database schema that holds Pagewright's tables. Pagewright keeps everything in its own
// schema so it can share a Supabase project with another app. Add this schema to
// Project Settings > API (Data API) > Exposed schemas.
export const SUPABASE_SCHEMA = 'pagewright';

// Storage bucket created by the migration.
export const SUPABASE_BUCKET = 'pagewright-media';
