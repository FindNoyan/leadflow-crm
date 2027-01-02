-- LeadFlow inbound webhook endpoints (existing databases).
-- Run once in Supabase SQL Editor. Idempotent: safe to re-run.
--
-- What this adds:
-- 1. webhook_endpoints: one row per owner secret. Only the SHA-256 hash
--    of the secret is stored, never the secret itself.
-- 2. webhook_deliveries: idempotency ledger. One row per processed
--    delivery key, so a retried webhook cannot create a second lead.
-- 3. ingest_lead_webhook(): security-definer function the API route
--    calls with the public anon key. It resolves secret hash -> owner
--    and inserts the lead as that owner. No service-role key needed.
--
-- After running this, create your endpoint (pick a long random secret,
-- keep it in the sending tool only, never in git or chat):
--   insert into public.webhook_endpoints (owner_id, label, secret_hash)
--   values ('<your auth user id>', 'Website form',
--           encode(sha256(convert_to('<your long random secret>', 'UTF8')), 'hex'));
-- Then POST leads to /api/webhooks/leads with header
--   x-webhook-secret: <your long random secret>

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
