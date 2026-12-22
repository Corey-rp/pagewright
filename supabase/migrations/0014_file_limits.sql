-- Pagewright 0014: raise the per-file upload limit to 500 MB.
-- REPLACED BY 0024_bigger_files.sql, which sets the limits per plan. You do not need to run this one.
--
-- DO NOT RUN THIS ON THE FREE SUPABASE PLAN. It needs a Supabase plan that allows uploads above
-- 50 MB (and a global file size limit under Storage > Settings of at least 500 MB). Until then the
-- storage buckets keep the 50 MB set in 0001 and 0006, and js/config.js keeps SERVER_MAX_FILE_MB = 50.
--
-- After running it, raise SERVER_MAX_FILE_MB in js/config.js to 500. The plans then show and enforce
-- 50 MB (Free), 100 MB (Starter) and 500 MB (Pro, Team). See "Raising upload limits" in SETUP-SUPABASE.md.
--
-- Safe to run more than once. Changes only the two Pagewright buckets.

update storage.buckets
   set file_size_limit = 524288000  -- 500 MB
 where id in ('pagewright-media', 'pagewright-private');
