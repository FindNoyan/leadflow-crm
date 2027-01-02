// Eval: webhook route decisions (secret header, batch cap, outcomes).
// Deterministic spec-compliance over synthetic fixtures, like the
// other LeadFlow evals. Run: node evals/run-webhook-route-eval.mjs
import {
  readWebhookSecret,
  isPlausibleWebhookSecret,
  webhookPayloadList,
  summarizeWebhookOutcomes,
  MAX_WEBHOOK_BATCH,
} from '../lib/webhookRoute.js';

const headers = (map) => ({ get: (name) => map[name.toLowerCase()] ?? null });
let passed = 0;
let total = 0;
function check(label, actual, expected) {
  total += 1;
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) passed += 1;
  else console.log(`FAIL ${label}: got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
}

check('x-webhook-secret header', readWebhookSecret(headers({ 'x-webhook-secret': '  abc  ' })), 'abc');
check('bearer token', readWebhookSecret(headers({ authorization: 'Bearer xyz' })), 'xyz');
check('direct header wins', readWebhookSecret(headers({ 'x-webhook-secret': 'a', authorization: 'Bearer b' })), 'a');
check('no secret', readWebhookSecret(headers({})), '');
check('non-bearer auth ignored', readWebhookSecret(headers({ authorization: 'Basic abc' })), '');
check('long secret plausible', isPlausibleWebhookSecret('x'.repeat(24)), true);
check('short secret rejected', isPlausibleWebhookSecret('short'), false);
check('single object payload', webhookPayloadList({ name: 'A' }), { payloads: [{ name: 'A' }] });
check('array payload', webhookPayloadList([{ name: 'A' }, { name: 'B' }]).payloads.length, 2);
check('empty array rejected', Boolean(webhookPayloadList([]).error), true);
check('oversized batch rejected', Boolean(webhookPayloadList(Array(MAX_WEBHOOK_BATCH + 1).fill({})).error), true);
check('non-object rejected', Boolean(webhookPayloadList('nope').error), true);
check('created -> 200', summarizeWebhookOutcomes([{ status: 'created' }]), { httpStatus: 200, created: 1, duplicate: 0, rejected: 0 });
check('duplicate retry -> 200', summarizeWebhookOutcomes([{ status: 'duplicate' }]).httpStatus, 200);
check('all rejected -> 422', summarizeWebhookOutcomes([{ status: 'rejected' }]).httpStatus, 422);
check('unauthorized hides counts', summarizeWebhookOutcomes([{ status: 'created' }, { status: 'unauthorized' }]), { httpStatus: 401, error: 'Invalid webhook secret.' });

console.log(`webhook-route eval: ${passed}/${total}`);
if (passed !== total) process.exit(1);
