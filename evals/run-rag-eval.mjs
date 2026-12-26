// LeadFlow RAG retrieval eval.
//
// Runs the golden questions in rag.golden.json against the real
// retrieveRelevant() / summarizeLeads() from lib/retrieval.js and reports
// top-1 source accuracy, must-include recall, and exclusion violations.
// Exits non-zero on any disagreement, so it can gate CI or a pre-push check.
//
// Honest scope: this measures the retrieval layer (which leads reach the
// prompt as sources), not Gemini's final wording. That layer is where
// hallucination is prevented in v1: if the right lead is not retrieved, the
// model cannot answer from it, and if closed/wrong leads are retrieved, the
// model may cite them. No API key or network needed, so it runs anywhere.
//
// Run: npm run eval  (runs the scoring eval first, then this one)

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;

// lib/retrieval.js is ESM for Next.js, but this package has no
// "type": "module", so a plain import would be treated as CommonJS.
// Importing the source through a data: URL keeps real ESM semantics
// without changing app config (same approach as run-evals.mjs).
const retrievalSource = await readFile(
  join(here, '..', 'lib', 'retrieval.js'),
  'utf8'
);
const { retrieveRelevant, summarizeLeads, formatLeadForPrompt } = await import(
  'data:text/javascript,' + encodeURIComponent(retrievalSource)
);

const golden = JSON.parse(
  await readFile(join(here, 'rag.golden.json'), 'utf8')
);

// Materialize follow-up dates relative to today so overdue cases stay
// overdue on any calendar date the eval is run.
const today = new Date();
today.setHours(12, 0, 0, 0);
const leads = golden.leads.map((lead) => {
  const { followUpInDays, ...rest } = lead;
  return {
    ...rest,
    follow_up_date:
      followUpInDays === null
        ? ''
        : new Date(today.getTime() + followUpInDays * DAY_MS)
            .toISOString()
            .slice(0, 10),
  };
});

const failures = [];

// Aggregate summary grounding: totals, per-stage counts, overdue count
// (Won/Lost with past dates must not count as overdue).
const summary = summarizeLeads(leads);
const expected = golden.expectedSummary;
if (
  summary.total !== expected.total ||
  summary.overdue !== expected.overdue ||
  Object.keys(expected.counts).some(
    (stage) => summary.counts[stage] !== expected.counts[stage]
  ) ||
  Object.keys(summary.counts).length !== Object.keys(expected.counts).length
) {
  failures.push(
    `FAIL: summary — expected ${JSON.stringify(expected)}, got ${JSON.stringify(summary)}`
  );
}

// Prompt formatting: the source block the model sees must carry the lead's
// name, stage, and notes, so answers can name their source.
const formatted = formatLeadForPrompt(leads[0]);
for (const needle of [leads[0].name, `Stage: ${leads[0].stage}`, leads[0].notes[0].body]) {
  if (!formatted.includes(needle)) {
    failures.push(`FAIL: formatLeadForPrompt missing "${needle}"`);
  }
}

let passed = 0;
let top1Correct = 0;
let includeTotal = 0;
let includeHit = 0;
let excludeTotal = 0;
let excludeViolations = 0;

for (const testCase of golden.cases) {
  const results = retrieveRelevant(leads, testCase.question, testCase.limit ?? 6);
  const ids = results.map((lead) => lead.id);
  const problems = [];

  const top = ids[0] ?? null;
  if (top === testCase.expectTop) {
    top1Correct += 1;
  } else {
    problems.push(`expected top ${testCase.expectTop}, got ${top}`);
  }

  for (const id of testCase.mustInclude) {
    includeTotal += 1;
    if (ids.includes(id)) {
      includeHit += 1;
    } else {
      problems.push(`missing required source ${id}`);
    }
  }

  for (const id of testCase.mustExclude) {
    excludeTotal += 1;
    if (ids.includes(id)) {
      excludeViolations += 1;
      problems.push(`wrong source ${id} was retrieved`);
    }
  }

  if (testCase.expectEmpty && ids.length !== 0) {
    problems.push(`expected no sources, got [${ids.join(', ')}]`);
  }
  if (testCase.expectLength !== undefined && ids.length !== testCase.expectLength) {
    problems.push(`expected ${testCase.expectLength} sources, got ${ids.length}`);
  }

  if (problems.length === 0) {
    passed += 1;
  } else {
    failures.push(
      `FAIL: ${testCase.name} ("${testCase.question}") — ${problems.join('; ')} [got: ${ids.join(', ') || 'none'}]`
    );
  }
}

const total = golden.cases.length;
console.log(`LeadFlow RAG retrieval eval: ${passed}/${total} cases passed`);
console.log(
  `Top-1 source accuracy: ${top1Correct}/${total} (${((top1Correct / total) * 100).toFixed(1)}%)`
);
console.log(
  `Must-include recall: ${includeHit}/${includeTotal} required sources retrieved`
);
console.log(
  `Exclusion violations: ${excludeViolations}/${excludeTotal} wrong sources retrieved`
);
console.log(
  `Summary grounding: total ${summary.total}, overdue ${summary.overdue} (Won/Lost excluded)`
);

if (failures.length > 0) {
  console.log('');
  for (const failure of failures) console.log(failure);
  process.exit(1);
}
