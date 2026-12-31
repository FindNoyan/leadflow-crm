-- LeadFlow CRM schema for Supabase (Postgres).
-- Run this whole file once in the Supabase dashboard: SQL Editor -> New query.
-- It assumes Supabase Auth is enabled. auth.users is managed by Supabase.
-- No data is inserted here; demo data lives only in the app (lib/demoData.js).

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  company text default '',
  city text default '',
  source text default 'Other',
  stage text not null default 'New'
    check (stage in ('New', 'Contacted', 'Replied', 'Meeting', 'Won', 'Lost')),
  service_needed text default '',
  email text default '',
  phone text default '',
  follow_up_date date,
  created_at timestamptz not null default now()
);

create table if not exists public.lead_notes (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now()
);

create index if not exists leads_owner_id_idx on public.leads (owner_id);
create index if not exists leads_stage_idx on public.leads (stage);
create index if not exists lead_notes_lead_id_idx on public.lead_notes (lead_id);

-- Duplicate-lead hard guarantee (one owner cannot hold the same person
-- twice). The app guard (lib/leadGuard.js) catches normal double entry;
-- these indexes also stop two tabs/devices submitting at the same moment.
-- Email matches case-insensitively; phone matches on the last 10 digits,
-- so +92 300 ... and 0300 ... count as one number, same as the app guard.
-- Empty email/phone are excluded: many leads legitimately have neither.
-- Existing databases: run supabase/migrations/2026-12-31-unique-lead-contact.sql
-- instead (it includes duplicate-check queries to run first).
create unique index if not exists leads_owner_email_unique_idx
  on public.leads (owner_id, lower(btrim(email)))
  where btrim(email) <> '';
create unique index if not exists leads_owner_phone_unique_idx
  on public.leads (owner_id, right(regexp_replace(phone, '[^0-9]', '', 'g'), 10))
  where length(regexp_replace(phone, '[^0-9]', '', 'g')) >= 7;

-- Row Level Security: every user sees and changes only their own rows.
alter table public.leads enable row level security;
alter table public.lead_notes enable row level security;

drop policy if exists "leads_select_own" on public.leads;
create policy "leads_select_own" on public.leads
  for select using (auth.uid() = owner_id);

drop policy if exists "leads_insert_own" on public.leads;
create policy "leads_insert_own" on public.leads
  for insert with check (auth.uid() = owner_id);

drop policy if exists "leads_update_own" on public.leads;
create policy "leads_update_own" on public.leads
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

drop policy if exists "leads_delete_own" on public.leads;
create policy "leads_delete_own" on public.leads
  for delete using (auth.uid() = owner_id);

drop policy if exists "lead_notes_select_own" on public.lead_notes;
create policy "lead_notes_select_own" on public.lead_notes
  for select using (auth.uid() = owner_id);

drop policy if exists "lead_notes_insert_own" on public.lead_notes;
create policy "lead_notes_insert_own" on public.lead_notes
  for insert with check (
    auth.uid() = owner_id
    and exists (
      select 1 from public.leads
      where public.leads.id = lead_id
      and public.leads.owner_id = auth.uid()
    )
  );

drop policy if exists "lead_notes_update_own" on public.lead_notes;
create policy "lead_notes_update_own" on public.lead_notes
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

drop policy if exists "lead_notes_delete_own" on public.lead_notes;
create policy "lead_notes_delete_own" on public.lead_notes
  for delete using (auth.uid() = owner_id);
