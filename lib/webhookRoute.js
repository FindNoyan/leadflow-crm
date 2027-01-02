// Pure helpers for POST /api/webhooks/leads.
//
// The route itself does three things: read the shared secret from a
// header, plan the payload(s) with lib/webhookIntake.js, and call the
// ingest_lead_webhook Postgres function, which is the only place that
// knows which owner a secret belongs to (the secret is stored only as
// a SHA-256 hash). These helpers are the decisions around that call —
// secret shape, batch cap, and how per-lead results become one HTTP
// status — kept pure so evals measure them offline.
//
// Security notes: the secret is never logged or echoed back, error
// wording never reveals whether a secret exists, and a missing/short
// secret is rejected before any database call.

export const MAX_WEBHOOK_BATCH = 20;
export const MIN_WEBHOOK_SECRET_LENGTH = 24;

// Accepts `x-webhook-secret: <secret>` or `Authorization: Bearer <secret>`.
// `headers` is anything with .get(name) (the Fetch Headers API).
export function readWebhookSecret(headers) {
  const direct = headers?.get?.('x-webhook-secret');
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const auth = headers?.get?.('authorization');
  if (typeof auth === 'string') {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1].trim();
  }
  return '';
}

export function isPlausibleWebhookSecret(secret) {
  return typeof secret === 'string' && secret.length >= MIN_WEBHOOK_SECRET_LENGTH;
}

// Normalise a request body to a payload list, or explain why not.
// One object = one lead; an array (HubSpot style) is capped so a single
// delivery cannot flood the pipeline.
export function webhookPayloadList(body) {
  if (Array.isArray(body)) {
    if (body.length === 0) return { error: 'Payload array is empty.' };
    if (body.length > MAX_WEBHOOK_BATCH) {
      return { error: `Too many leads in one delivery (max ${MAX_WEBHOOK_BATCH}).` };
    }
    return { payloads: body };
  }
  if (body && typeof body === 'object') return { payloads: [body] };
  return { error: 'Payload must be a JSON object or an array of objects.' };
}

// Fold per-lead outcomes into counts + one HTTP status.
// outcomes: [{ status: 'created' | 'duplicate' | 'rejected' | 'unauthorized' }]
// Unauthorized anywhere means the secret is wrong: 401, generic wording,
// and no counts that would help guessing. Otherwise 200 when at least
// one lead was created or recognised as a duplicate (the delivery was
// processed; retries must not error), 422 when every lead was rejected.
export function summarizeWebhookOutcomes(outcomes) {
  const list = Array.isArray(outcomes) ? outcomes : [];
  if (list.some((o) => o?.status === 'unauthorized')) {
    return { httpStatus: 401, error: 'Invalid webhook secret.' };
  }
  const counts = { created: 0, duplicate: 0, rejected: 0 };
  for (const outcome of list) {
    if (outcome?.status in counts) counts[outcome.status] += 1;
    else counts.rejected += 1;
  }
  const processed = counts.created + counts.duplicate;
  return { httpStatus: processed > 0 ? 200 : 422, ...counts };
}
