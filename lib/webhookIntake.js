// Pure inbound-webhook intake planning for leads (client integrations).
//
// Why this exists: after CSV import, the next way leads arrive is a
// webhook — a form tool, a landing page, or HubSpot POSTing one contact
// at a time. A webhook endpoint that inserts whatever JSON it receives
// would recreate every problem lib/leadGuard.js exists to stop, plus a
// new one: webhook senders retry, so the same event can arrive twice
// (idempotency: processing the same event twice must not create two
// leads).
//
// This module is the planning half only: payload in, decision out —
// create this cleaned lead, skip it as a duplicate, or reject it with a
// plain reason. Nothing is written here. The HTTP route (secret check,
// owner/workspace mapping, insert) is a separate slice, because which
// user a webhook belongs to is an auth decision, not a parsing one.
// Pure (no React, no Supabase) so evals measure it offline:
// see evals/run-webhook-intake-eval.mjs.
//
// Supported payload shapes:
// 1. Generic form/webhook JSON: { name, email, phone, company, city,
//    source, service_needed / service, stage, follow_up_date, id }.
// 2. HubSpot contact: { id / vid / objectId, properties: { firstname,
//    lastname, email, phone, company, city, hs_lead_status,
//    lifecyclestage, ... } }. HubSpot also sends webhook events as an
//    array; planWebhookBatch() plans each element and also dedupes
//    inside the batch itself.
//
// Honest limits: no signature verification here (that needs the shared
// secret, which belongs in the route), and a payload with no name is
// rejected rather than guessing a name from the email address.

import { cleanLeadFields, findDuplicateLead, LEAD_STAGES } from './leadGuard.js';

// External stage/status words -> LeadFlow pipeline stages. A webhook may
// move a lead forward to Meeting, but it never closes one: Won/Lost are
// human decisions in the pipeline, so unknown/closed words land on New
// instead of silently winning or losing a lead.
const STAGE_ALIASES = {
  new: 'New',
  lead: 'New',
  subscriber: 'New',
  contacted: 'Contacted',
  'attempted to contact': 'Contacted',
  replied: 'Replied',
  connected: 'Replied',
  'in progress': 'Replied',
  meeting: 'Meeting',
  'meeting booked': 'Meeting',
  'sales qualified lead': 'Meeting',
  opportunity: 'Meeting',
};

export function mapWebhookStage(value) {
  const key = String(value || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (!key) return 'New';
  const exact = LEAD_STAGES.find((stage) => stage.toLowerCase() === key);
  if (exact && exact !== 'Won' && exact !== 'Lost') return exact;
  return STAGE_ALIASES[key] || 'New';
}

function text(value) {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';
}

// One payload -> raw LeadFlow-shaped fields (not yet cleaned/validated).
export function extractWebhookFields(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  const props =
    payload.properties && typeof payload.properties === 'object'
      ? payload.properties
      : null;
  const isHubSpot = Boolean(props);
  const source = isHubSpot ? props : payload;
  const first = text(source.firstname || source.first_name);
  const last = text(source.lastname || source.last_name);
  const name = text(source.name || source.full_name) || [first, last].filter(Boolean).join(' ');
  return {
    externalId: text(payload.objectId ?? payload.vid ?? payload.id ?? source.hs_object_id),
    provider: isHubSpot ? 'hubspot' : 'webhook',
    fields: {
      name,
      company: text(source.company),
      city: text(source.city),
      source: text(source.source || source.original_source) || (isHubSpot ? 'HubSpot' : 'Webhook'),
      stage: mapWebhookStage(
        source.stage || source.status || source.hs_lead_status || source.lifecyclestage,
      ),
      service_needed: text(source.service_needed || source.service || source.interest),
      email: text(source.email),
      phone: text(source.phone || source.mobile || source.mobilephone),
      follow_up_date: text(source.follow_up_date) || null,
    },
  };
}

// Stable key for "this exact event/contact was already processed".
// External id wins; without one, fall back to the cleaned email, then
// phone digits. Null when the payload carries nothing stable to key on.
export function webhookIdempotencyKey(extracted, cleaned) {
  if (extracted?.externalId) return `${extracted.provider}:${extracted.externalId}`;
  if (cleaned?.email) return `${extracted?.provider || 'webhook'}:email:${cleaned.email}`;
  const digits = String(cleaned?.phone || '').replace(/\D/g, '');
  if (digits.length >= 7) return `${extracted?.provider || 'webhook'}:phone:${digits.slice(-10)}`;
  return null;
}

// Plan one payload against the leads that already exist.
// Returns { action: 'create' | 'skip-duplicate' | 'reject', ... }.
export function planWebhookLead(payload, existingLeads = []) {
  const extracted = extractWebhookFields(payload);
  if (!extracted) {
    return { action: 'reject', reason: 'Payload must be a JSON object for one lead.' };
  }
  let lead;
  try {
    lead = cleanLeadFields(extracted.fields);
  } catch (error) {
    return { action: 'reject', reason: error.message };
  }
  const idempotencyKey = webhookIdempotencyKey(extracted, lead);
  const duplicate = findDuplicateLead(existingLeads, lead);
  if (duplicate) {
    return {
      action: 'skip-duplicate',
      lead,
      idempotencyKey,
      matchedOn: duplicate.matchedOn,
      reason: `A lead with this ${duplicate.matchedOn} already exists: ${duplicate.lead.name}.`,
    };
  }
  return { action: 'create', lead, idempotencyKey };
}

// Plan a batch (HubSpot sends arrays). Leads planned earlier in the same
// batch count as existing, so a retried/duplicated event inside one
// delivery is skipped instead of creating twins.
export function planWebhookBatch(payloads, existingLeads = []) {
  const list = Array.isArray(payloads) ? payloads : [payloads];
  const known = [...(existingLeads || [])];
  const plans = [];
  for (const payload of list) {
    const plan = planWebhookLead(payload, known);
    plans.push(plan);
    if (plan.action === 'create') known.push({ id: `planned-${plans.length}`, ...plan.lead });
  }
  return plans;
}
