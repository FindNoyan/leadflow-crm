// LeadFlow scoring eval.
//
// Runs the golden dataset in scoring.golden.json against the real
// scoreLead() from lib/scoring.js and reports accuracy, per-class
// precision/recall, and a confusion matrix. Exits non-zero if any case
// disagrees with its label, so it can gate CI or a pre-push check.
//
// Honest scope: scoring is deterministic and rule-based, so this is a
// spec-compliance eval, not ML accuracy. The labels encode the intended
// product behaviour documented in lib/scoring.js. If a rule changes on
// purpose, update the labels in the same commit and the diff shows
// exactly which behaviours moved.
//
// Run: npm run eval

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;

// Fixed "now" (local noon) so date offsets never drift with the calendar
// or timezone edges.
const NOW = new Date(2026, 11, 25, 12, 0, 0);

// lib/scoring.js is ESM for Next.js, but this package has no
// "type": "module", so a plain import would be treated as CommonJS.
// Importing the source through a data: URL keeps real ESM semantics
// without changing app config.
const scoringSource = await readFile(join(here, '..', 'lib', 'scoring.js'), 'utf8');
const { scoreLead } = await import(
  'data:text/javascript,' + encodeURIComponent(scoringSource)
);

const golden = JSON.parse(
  await readFile(join(here, 'scoring.golden.json'), 'utf8')
);

function materialize(testCase) {
  const lead = { stage: testCase.stage, notes: [] };
  if (testCase.followUpInDays !== null) {
    const d = new Date(NOW.getTime() + testCase.followUpInDays * DAY_MS);
    lead.follow_up_date = d.toISOString().slice(0, 10);
  }
  if (testCase.lastNoteDaysAgo !== null) {
    const created = new Date(NOW.getTime() - testCase.lastNoteDaysAgo * DAY_MS);
    lead.notes = [{ created_at: created.toISOString() }];
  }
  return lead;
}

const levels = ['Hot', 'Warm', 'Cold'];
const confusion = Object.fromEntries(
  levels.map((expected) => [
    expected,
    Object.fromEntries(levels.map((actual) => [actual, 0])),
  ])
);

let passed = 0;
const failures = [];

for (const testCase of golden.cases) {
  const { level } = scoreLead(materialize(testCase), NOW);
  confusion[testCase.expected][level] += 1;
  if (level === testCase.expected) {
    passed += 1;
  } else {
    failures.push(
      `FAIL: ${testCase.name} — expected ${testCase.expected}, got ${level}`
    );
  }
}

const total = golden.cases.length;
console.log(`LeadFlow scoring eval: ${passed}/${total} passed`);
console.log(
  `Accuracy: ${((passed / total) * 100).toFixed(1)}% on ${total} labelled cases`
);
console.log('');
console.log('Per-class precision / recall:');
for (const level of levels) {
  const tp = confusion[level][level];
  const predicted = levels.reduce((sum, e) => sum + confusion[e][level], 0);
  const actual = levels.reduce((sum, a) => sum + confusion[level][a], 0);
  const precision = predicted ? ((tp / predicted) * 100).toFixed(1) : 'n/a';
  const recall = actual ? ((tp / actual) * 100).toFixed(1) : 'n/a';
  console.log(`  ${level}: precision ${precision}%  recall ${recall}%  (support ${actual})`);
}
console.log('');
console.log('Confusion matrix (rows = expected, cols = actual):');
console.log('        ' + levels.map((l) => l.padStart(5)).join(''));
for (const expected of levels) {
  console.log(
    expected.padEnd(8) +
      levels.map((actual) => String(confusion[expected][actual]).padStart(5)).join('')
  );
}

if (failures.length > 0) {
  console.log('');
  for (const failure of failures) console.log(failure);
  process.exit(1);
}
