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

-- Inbound webhook endpoints + delivery ledger + ingest function.
-- Existing databases: run supabase/migrations/2027-01-02-webhook-endpoints.sql
-- instead. Only SHA-256 secret hashes are stored; see that file for how
-- to create an endpoint row.
create table if not exists public.webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  label text not null default 'Webhook',
  secret_hash text not null unique
    check (secret_hash ~ '^[0-9a-f]{64}$'),
  enabled boolean not null default true,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  endpoint_id uuid not null references public.webhook_endpoints (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  idempotency_key text not null,
  lead_id uuid references public.leads (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (endpoint_id, idempotency_key)
);

alter table public.webhook_endpoints enable row level security;
alter table public.webhook_deliveries enable row level security;

drop policy if exists "webhook_endpoints_own" on public.webhook_endpoints;
create policy "webhook_endpoints_own" on public.webhook_endpoints
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
drop policy if exists "webhook_deliveries_select_own" on public.webhook_deliveries;
create policy "webhook_deliveries_select_own" on public.webhook_deliveries
  for select using (auth.uid() = owner_id);

create or replace function public.ingest_lead_webhook(
  p_secret text,
  p_lead jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_endpoint public.webhook_endpoints%rowtype;
  v_delivery_id uuid;
  v_lead_id uuid;
  v_stage text := coalesce(nullif(btrim(p_lead ->> 'stage'), ''), 'New');
begin
  select * into v_endpoint
  from public.webhook_endpoints
  where secret_hash = encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex')
    and enabled;
  if not found then
    return jsonb_build_object('status', 'unauthorized');
  end if;

  -- Server-side whitelist, independent of the API route: a caller with
  -- a valid secret still cannot close a lead (Won/Lost are human
  -- decisions) or store oversized fields.
  if coalesce(btrim(p_lead ->> 'name'), '') = '' then
    return jsonb_build_object('status', 'rejected', 'reason', 'Name is required.');
  end if;
  if v_stage not in ('New', 'Contacted', 'Replied', 'Meeting') then
    v_stage := 'New';
  end if;

  -- Claim the delivery first: a concurrent retry hits the unique
  -- constraint here instead of inserting a twin lead.
  if p_idempotency_key is not null and btrim(p_idempotency_key) <> '' then
    insert into public.webhook_deliveries (endpoint_id, owner_id, idempotency_key)
    values (v_endpoint.id, v_endpoint.owner_id, left(p_idempotency_key, 200))
    on conflict (endpoint_id, idempotency_key) do nothing
    returning id into v_delivery_id;
    if v_delivery_id is null then
      return jsonb_build_object('status', 'duplicate');
    end if;
  end if;

  begin
    insert into public.leads (
      owner_id, name, company, city, source, stage, service_needed,
      email, phone, follow_up_date
    ) values (
      v_endpoint.owner_id,
      left(btrim(p_lead ->> 'name'), 200),
      left(coalesce(p_lead ->> 'company', ''), 200),
      left(coalesce(p_lead ->> 'city', ''), 120),
      left(coalesce(nullif(btrim(p_lead ->> 'source'), ''), 'Webhook'), 120),
      v_stage,
      left(coalesce(p_lead ->> 'service_needed', ''), 200),
      left(coalesce(p_lead ->> 'email', ''), 254),
      left(coalesce(p_lead ->> 'phone', ''), 40),
      nullif(p_lead ->> 'follow_up_date', '')::date
    )
    returning id into v_lead_id;
  exception when unique_violation then
    -- Same email/phone already held by this owner (unique indexes).
    return jsonb_build_object('status', 'duplicate');
  end;

  if v_delivery_id is not null then
    update public.webhook_deliveries set lead_id = v_lead_id where id = v_delivery_id;
  end if;
  update public.webhook_endpoints set last_used_at = now() where id = v_endpoint.id;
  return jsonb_build_object('status', 'created', 'lead_id', v_lead_id);
end;
$$;

revoke all on function public.ingest_lead_webhook(text, jsonb, text) from public;
grant execute on function public.ingest_lead_webhook(text, jsonb, text) to anon, authenticated;
