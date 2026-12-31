-- Migration: duplicate-lead hard guarantee for existing LeadFlow databases.
-- Run once in the Supabase dashboard: SQL Editor -> New query.
-- Fresh installs do not need this file; supabase/schema.sql already
-- creates the same indexes.
--
-- STEP 1 (check first): if either query below returns rows, those leads
-- are duplicates of each other. Merge or delete the extras in the app,
-- then run STEP 2. Creating a unique index over existing duplicates
-- fails, which is Postgres protecting the data, not a broken migration.
--
--   select owner_id, lower(btrim(email)) as email, count(*)
--   from public.leads
--   where btrim(email) <> ''
--   group by owner_id, lower(btrim(email))
--   having count(*) > 1;
--
--   select owner_id,
--          right(regexp_replace(phone, '[^0-9]', '', 'g'), 10) as phone_key,
--          count(*)
--   from public.leads
--   where length(regexp_replace(phone, '[^0-9]', '', 'g')) >= 7
--   group by owner_id, right(regexp_replace(phone, '[^0-9]', '', 'g'), 10)
--   having count(*) > 1;
--
-- STEP 2: the indexes. Email matches case-insensitively; phone matches
-- on the last 10 digits, so +92 300 ... and 0300 ... count as one
-- number, exactly like the app guard in lib/leadGuard.js. Empty
-- email/phone are excluded: many leads legitimately have neither.

create unique index if not exists leads_owner_email_unique_idx
  on public.leads (owner_id, lower(btrim(email)))
  where btrim(email) <> '';

create unique index if not exists leads_owner_phone_unique_idx
  on public.leads (owner_id, right(regexp_replace(phone, '[^0-9]', '', 'g'), 10))
  where length(regexp_replace(phone, '[^0-9]', '', 'g')) >= 7;
