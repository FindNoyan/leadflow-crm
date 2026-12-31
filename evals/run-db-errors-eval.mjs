// Golden eval for lib/dbErrors.js: Postgres duplicate errors must reach
// the user as plain wording, and every other error must pass through
// unchanged. Run with: npm run eval (or node evals/run-db-errors-eval.mjs).
import { friendlyLeadDbError } from '../lib/dbErrors.js';

const cases = [
  {
    name: 'email unique index violation names the email',
    error: {
      code: '23505',
      message:
        'duplicate key value violates unique constraint "leads_owner_email_unique_idx"',
      details: 'Key (owner_id, lower(btrim(email)))=(u1, a@b.com) already exists.',
    },
    expectIncludes: 'this email already exists',
  },
  {
    name: 'phone unique index violation names the phone',
    error: {
      code: '23505',
      message:
        'duplicate key value violates unique constraint "leads_owner_phone_unique_idx"',
    },
    expectIncludes: 'this phone already exists',
  },
  {
    name: 'index named only in details still matches',
    error: {
      code: '23505',
      message: 'duplicate key value violates unique constraint',
      details: 'leads_owner_email_unique_idx',
    },
    expectIncludes: 'this email already exists',
  },
  {
    name: 'unknown unique violation is still plain, never raw SQL',
    error: { code: '23505', message: 'duplicate key value violates unique constraint "other_idx"' },
    expectIncludes: 'already exists',
    expectExcludes: 'duplicate key',
  },
  {
    name: 'duplicate-key wording without a code still maps by index name',
    error: {
      message:
        'duplicate key value violates unique constraint "leads_owner_phone_unique_idx"',
    },
    expectIncludes: 'this phone already exists',
  },
  {
    name: 'RLS error passes through unchanged',
    error: { code: '42501', message: 'new row violates row-level security policy' },
    expectExact: 'new row violates row-level security policy',
  },
  {
    name: 'network-style error passes through unchanged',
    error: { message: 'Failed to fetch' },
    expectExact: 'Failed to fetch',
  },
  {
    name: 'missing error uses the fallback',
    error: null,
    fallback: 'Could not create lead.',
    expectExact: 'Could not create lead.',
  },
  {
    name: 'error without a message uses the fallback',
    error: { code: 'XX000' },
    fallback: 'Could not import leads.',
    expectExact: 'Could not import leads.',
  },
];

let passed = 0;
for (const testCase of cases) {
  const actual = friendlyLeadDbError(testCase.error, testCase.fallback);
  const ok =
    (testCase.expectExact === undefined || actual === testCase.expectExact) &&
    (testCase.expectIncludes === undefined || actual.includes(testCase.expectIncludes)) &&
    (testCase.expectExcludes === undefined || !actual.includes(testCase.expectExcludes));
  if (ok) {
    passed += 1;
  } else {
    console.error(`FAIL: ${testCase.name}\n  got: ${actual}`);
  }
}
console.log(`db-errors eval: ${passed}/${cases.length}`);
if (passed !== cases.length) process.exit(1);
