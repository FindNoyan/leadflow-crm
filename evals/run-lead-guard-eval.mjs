// Golden-case eval for lib/leadGuard.js (data reliability on lead writes).
// Run: node evals/run-lead-guard-eval.mjs  (also part of `npm run eval`)
// Exits non-zero if any case disagrees, so a guard regression cannot ship
// quietly. Cases pin: normalization, duplicate matching (email then
// phone, local vs international), the field whitelist, and validation.

import {
  assertNoDuplicateLead,
  cleanLeadFields,
  cleanLeadPatch,
  findDuplicateLead,
  normalizeEmail,
  normalizePhone,
  phonesMatch,
} from '../lib/leadGuard.js';

const existing = [
  { id: 'a', name: 'Ahmed Khan', company: 'Khan Textiles', email: 'ahmed@example.com', phone: '+92 300 1234567' },
  { id: 'b', name: 'Sara Malik', company: 'Malik Interiors', email: '', phone: '' },
  { id: 'c', name: 'David Smith', company: 'Smith Logistics', email: 'david@example.com', phone: '0300 7654321' },
];

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

function eq(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function throws(fn, pattern, label) {
  try {
    fn();
  } catch (error) {
    if (pattern.test(error.message)) return;
    throw new Error(`${label}: wrong error "${error.message}"`);
  }
  throw new Error(`${label}: expected an error, none thrown`);
}

// Normalization
check('email trims and lowercases', () => eq(normalizeEmail('  Ahmed@Example.COM '), 'ahmed@example.com', 'email'));
check('phone keeps digits only', () => eq(normalizePhone('+92 (300) 123-4567'), '923001234567', 'phone'));
check('phone folds 00 international prefix', () => eq(normalizePhone('0092 300 1234567'), '923001234567', 'phone'));
check('local and international phone match', () => eq(phonesMatch('0300 1234567', '+92 300 1234567'), true, 'match'));
check('different phones do not match', () => eq(phonesMatch('0300 1234567', '0300 7654321'), false, 'match'));
check('empty phones never match', () => eq(phonesMatch('', ''), false, 'match'));

// Duplicate detection
check('duplicate email matches despite case/spacing', () => {
  const hit = findDuplicateLead(existing, { email: ' AHMED@example.com ', phone: '' });
  eq(hit?.lead.id, 'a', 'lead');
  eq(hit?.matchedOn, 'email', 'matchedOn');
});
check('duplicate phone matches local vs international', () => {
  const hit = findDuplicateLead(existing, { email: '', phone: '0300-1234567' });
  eq(hit?.lead.id, 'a', 'lead');
  eq(hit?.matchedOn, 'phone', 'matchedOn');
});
check('email match wins over phone match', () => {
  const hit = findDuplicateLead(existing, { email: 'david@example.com', phone: '+92 300 1234567' });
  eq(hit?.lead.id, 'c', 'lead');
  eq(hit?.matchedOn, 'email', 'matchedOn');
});
check('empty email and phone match nobody', () => {
  eq(findDuplicateLead(existing, { email: '', phone: '' }), null, 'hit');
});
check('new person is not a duplicate', () => {
  eq(findDuplicateLead(existing, { email: 'new@example.com', phone: '0321 9998887' }), null, 'hit');
});
check('editing a lead does not flag itself', () => {
  eq(findDuplicateLead(existing, { email: 'ahmed@example.com', phone: '+92 300 1234567' }, 'a'), null, 'hit');
});
check('assert throws a named duplicate error', () => {
  throws(
    () => assertNoDuplicateLead(existing, { email: 'ahmed@example.com', phone: '' }),
    /already exists: Ahmed Khan \(Khan Textiles\)/,
    'assert',
  );
});

// Cleaning / whitelist / validation
check('create trims, lowercases email, applies defaults', () => {
  const cleaned = cleanLeadFields({ name: '  New Lead ', email: ' New@Example.com ' });
  eq(cleaned.name, 'New Lead', 'name');
  eq(cleaned.email, 'new@example.com', 'email');
  eq(cleaned.stage, 'New', 'stage');
  eq(cleaned.source, 'Other', 'source');
  eq(cleaned.follow_up_date, null, 'follow_up_date');
});
check('create drops non-writable fields', () => {
  const cleaned = cleanLeadFields({ name: 'X', id: 'fake', owner_id: 'fake', created_at: 'fake', notes: [] });
  eq('id' in cleaned, false, 'id');
  eq('owner_id' in cleaned, false, 'owner_id');
  eq('created_at' in cleaned, false, 'created_at');
  eq('notes' in cleaned, false, 'notes');
});
check('create requires a name', () => throws(() => cleanLeadFields({ name: '  ' }), /name is required/, 'name'));
check('create rejects a bad email', () => throws(() => cleanLeadFields({ name: 'X', email: 'not-an-email' }), /email/, 'email'));
check('create rejects a too-short phone', () => throws(() => cleanLeadFields({ name: 'X', phone: '123' }), /phone/, 'phone'));
check('create rejects an unknown stage', () => throws(() => cleanLeadFields({ name: 'X', stage: 'Almost' }), /Stage must be/, 'stage'));
check('create rejects a bad follow-up date', () => throws(() => cleanLeadFields({ name: 'X', follow_up_date: 'next week' }), /Follow-up date/, 'date'));
check('patch keeps only sent writable fields', () => {
  eq(cleanLeadPatch({ stage: 'Contacted', owner_id: 'fake' }), { stage: 'Contacted' }, 'patch');
});
check('patch with nothing writable is an error', () => {
  throws(() => cleanLeadPatch({ owner_id: 'fake' }), /Nothing to update/, 'patch');
});

console.log(`\nLead guard eval: ${passed}/${passed + failed} passed`);
if (failed > 0) process.exit(1);
