// POST /api/webhooks/leads — inbound lead webhook (generic + HubSpot).
//
// Auth model: the sender presents a per-owner shared secret in the
// `x-webhook-secret` header (or as a Bearer token). The secret itself
// is never stored: Postgres holds only its SHA-256 hash in
// webhook_endpoints, and the ingest_lead_webhook function (security
// definer) resolves hash -> owner and inserts as that owner. No
// service-role key is used anywhere; this route calls the function
// with the public anon key, and RLS still guards every table.
//
// Flow: secret shape check -> plan payload(s) through the same lead
// guard as the form/CSV paths -> one RPC per planned lead. Duplicate
// deliveries are recognised twice over: the idempotency key in
// webhook_deliveries, and the per-owner unique indexes on email/phone.
//
// Honest limits: an endpoint row must exist before this route accepts
// anything (create one with the SQL in supabase/migrations/
// 2027-01-02-webhook-endpoints.sql; a settings UI is a later slice),
// and there is no rate limiting yet beyond the batch cap.

import { createClient } from '@supabase/supabase-js';
import { planWebhookBatch } from '../../../../lib/webhookIntake';
import {
  readWebhookSecret,
  isPlausibleWebhookSecret,
  webhookPayloadList,
  summarizeWebhookOutcomes,
} from '../../../../lib/webhookRoute';

export async function POST(request) {
  const secret = readWebhookSecret(request.headers);
  if (!isPlausibleWebhookSecret(secret)) {
    return Response.json({ error: 'Invalid webhook secret.' }, { status: 401 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Payload must be valid JSON.' }, { status: 400 });
  }
  const { payloads, error: listError } = webhookPayloadList(body);
  if (listError) return Response.json({ error: listError }, { status: 400 });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    return Response.json(
      { error: 'Webhook intake is not configured on this deployment.' },
      { status: 503 },
    );
  }
  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false },
  });

  // Intra-batch dedupe happens here; duplicates against existing leads
  // are decided in Postgres, where the owner is known.
  const plans = planWebhookBatch(payloads, []);
  const outcomes = [];
  for (const plan of plans) {
    if (plan.action === 'reject') {
      outcomes.push({ status: 'rejected', reason: plan.reason });
      continue;
    }
    if (plan.action === 'skip-duplicate') {
      outcomes.push({ status: 'duplicate', reason: plan.reason });
      continue;
    }
    const { data, error } = await supabase.rpc('ingest_lead_webhook', {
      p_secret: secret,
      p_lead: plan.lead,
      p_idempotency_key: plan.idempotencyKey,
    });
    if (error) {
      // Never echo database detail or the secret back to the sender.
      return Response.json(
        { error: 'Webhook intake failed. Please retry later.' },
        { status: 502 },
      );
    }
    outcomes.push({ status: data?.status || 'rejected' });
    if (data?.status === 'unauthorized') break;
  }

  const summary = summarizeWebhookOutcomes(outcomes);
  if (summary.error) {
    return Response.json({ error: summary.error }, { status: summary.httpStatus });
  }
  const { httpStatus, ...counts } = summary;
  return Response.json(counts, { status: httpStatus });
}
