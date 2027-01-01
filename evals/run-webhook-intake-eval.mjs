// Golden eval for lib/webhookIntake.js — inbound webhook planning.
// Run: node evals/run-webhook-intake-eval.mjs (also part of npm run eval).
import {
  mapWebhookStage,
  planWebhookBatch,
  planWebhookLead,
} from '../lib/webhookIntake.js';

const existing = [
  { id: 'l1', name: 'Ayesha Khan', email: 'ayesha@example.com', phone: '0300 1234567' },
];

const cases = [];
function check(name, condition) { cases.push({ name, pass: Boolean(condition) }); }

// Generic payloads
let plan = planWebhookLead({ name: ' Bilal Ahmed ', email: 'BILAL@Example.com', service: 'CRM setup' }, existing);
check('generic create: trimmed, email normalized, service mapped', plan.action === 'create' && plan.lead.name === 'Bilal Ahmed' && plan.lead.email === 'bilal@example.com' && plan.lead.service_needed === 'CRM setup' && plan.lead.source === 'Webhook' && plan.lead.stage === 'New');
check('generic create: idempotency key falls back to email', plan.idempotencyKey === 'webhook:email:bilal@example.com');

plan = planWebhookLead({ id: 42, name: 'Bilal Ahmed', email: 'bilal@example.com' }, existing);
check('external id wins for idempotency key', plan.idempotencyKey === 'webhook:42');

plan = planWebhookLead({ name: 'Ayesha Again', email: ' AYESHA@example.com ' }, existing);
check('duplicate by email is skipped, not created', plan.action === 'skip-duplicate' && plan.matchedOn === 'email');

plan = planWebhookLead({ name: 'Someone Else', phone: '+92 300 1234567' }, existing);
check('duplicate by phone (international vs local) is skipped', plan.action === 'skip-duplicate' && plan.matchedOn === 'phone');

plan = planWebhookLead({ email: 'noname@example.com' }, existing);
check('missing name is rejected, never guessed from email', plan.action === 'reject');

plan = planWebhookLead({ name: 'Bad Email', email: 'not-an-email' }, existing);
check('invalid email is rejected by the guard', plan.action === 'reject');

plan = planWebhookLead('just a string', existing);
check('non-object payload is rejected', plan.action === 'reject');

plan = planWebhookLead({ name: 'Owner Trick', email: 'trick@example.com', owner_id: 'someone-else', id: 'x' }, existing);
check('unexpected fields never reach the cleaned lead', plan.action === 'create' && !('owner_id' in plan.lead) && !('id' in plan.lead));

// HubSpot shape
plan = planWebhookLead({ objectId: 123, properties: { firstname: 'Fatima', lastname: 'Noor', email: 'fatima@example.com', company: 'Noor Studio', city: 'Lahore', hs_lead_status: 'CONNECTED' } }, existing);
check('HubSpot contact: name joined, source HubSpot, status mapped', plan.action === 'create' && plan.lead.name === 'Fatima Noor' && plan.lead.source === 'HubSpot' && plan.lead.stage === 'Replied' && plan.lead.company === 'Noor Studio');
check('HubSpot idempotency key uses objectId', plan.idempotencyKey === 'hubspot:123');

plan = planWebhookLead({ vid: 7, properties: { firstname: 'Only First', email: 'only@example.com', lifecyclestage: 'opportunity' } }, existing);
check('HubSpot vid + lifecycle stage maps to Meeting', plan.action === 'create' && plan.lead.name === 'Only First' && plan.lead.stage === 'Meeting' && plan.idempotencyKey === 'hubspot:7');

// Stage safety
check('webhook can never close a lead as Won', mapWebhookStage('Won') === 'New');
check('webhook can never close a lead as Lost', mapWebhookStage('lost') === 'New');
check('unknown stage words land on New', mapWebhookStage('banana') === 'New');
check('known stage words map forward', mapWebhookStage('meeting_booked') === 'Meeting' && mapWebhookStage('attempted-to-contact') === 'Contacted');

// Batch: duplicated event inside one delivery creates one lead only
const batch = planWebhookBatch([
  { objectId: 1, properties: { firstname: 'Retry', lastname: 'Case', email: 'retry@example.com' } },
  { objectId: 1, properties: { firstname: 'Retry', lastname: 'Case', email: 'retry@example.com' } },
  { name: 'Bad Row', email: 'nope' },
], existing);
check('batch: first creates, retried duplicate skips, bad row rejects', batch[0].action === 'create' && batch[1].action === 'skip-duplicate' && batch[2].action === 'reject');

const single = planWebhookBatch({ name: 'Solo', email: 'solo@example.com' }, existing);
check('batch accepts a single object too', single.length === 1 && single[0].action === 'create');

const failed = cases.filter((c) => !c.pass);
for (const c of cases) console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.name}`);
console.log(`\nWebhook intake eval: ${cases.length - failed.length}/${cases.length}`);
if (failed.length) process.exit(1);
