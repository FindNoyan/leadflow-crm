// LeadFlow workflow-loop eval.
//
// Golden cases for lib/workflow.js: the next-action rules and the
// "draft approved and sent by the user" bookkeeping. Exits non-zero on
// any disagreement, like the scoring and RAG evals. Deterministic rules,
// so this is a spec-compliance eval, not ML accuracy.
//
// Run: npm run eval (runs scoring, RAG, then this)

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const NOW = new Date(2026, 11, 27, 12, 0, 0); // fixed local noon

const source = await readFile(join(here, '..', 'lib', 'workflow.js'), 'utf8');
const { nextAction, planOutreachSent, datePlusDays } = await import(
  'data:text/javascript,' + encodeURIComponent(source)
);

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) passed += 1;
  else {
    failed += 1;
    console.log(`FAIL ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

// Next action, one case per rule plus boundaries.
const actionCases = [
  [{ stage: 'Won', follow_up_date: '2026-12-20' }, 'none'],
  [{ stage: 'Lost', follow_up_date: '2026-12-20' }, 'none'],
  [{ stage: 'Contacted', follow_up_date: '2026-12-26' }, 'follow_up_overdue'],
  [{ stage: 'New', follow_up_date: '2026-12-01' }, 'follow_up_overdue'],
  [{ stage: 'Replied', follow_up_date: '2026-12-27' }, 'follow_up_today'],
  [{ stage: 'Meeting', follow_up_date: '2026-12-30' }, 'confirm_meeting'],
  [{ stage: 'Replied', follow_up_date: '' }, 'reply_and_book'],
  [{ stage: 'Contacted', follow_up_date: '' }, 'set_follow_up'],
  [{ stage: 'Contacted', follow_up_date: null }, 'set_follow_up'],
  [{ stage: 'Contacted', follow_up_date: '2026-12-30' }, 'wait_for_reply'],
  [{ stage: 'New', follow_up_date: '' }, 'generate_draft'],
  [{ stage: 'New', follow_up_date: '2027-01-05' }, 'generate_draft'],
];
actionCases.forEach(([lead, key], i) => check(`nextAction[${i}] ${lead.stage}`, nextAction(lead, NOW).key, key));

// Outreach-sent bookkeeping.
check('datePlusDays +3', datePlusDays(NOW, 3), '2026-12-30');
check('datePlusDays month edge', datePlusDays(new Date(2026, 11, 30, 12), 3), '2027-01-02');
check(
  'New -> Contacted + follow-up',
  planOutreachSent({ stage: 'New', follow_up_date: '' }, NOW).patch,
  { stage: 'Contacted', follow_up_date: '2026-12-30' },
);
check(
  'Contacted stays, follow-up rescheduled',
  planOutreachSent({ stage: 'Contacted', follow_up_date: '2026-12-28' }, NOW).patch,
  { follow_up_date: '2026-12-30' },
);
check(
  'Replied keeps stage and existing follow-up',
  planOutreachSent({ stage: 'Replied', follow_up_date: '2026-12-29' }, NOW).patch,
  {},
);
check(
  'Meeting without a date gets one, stage kept',
  planOutreachSent({ stage: 'Meeting', follow_up_date: '' }, NOW).patch,
  { follow_up_date: '2026-12-30' },
);
check('Won has no outreach step', planOutreachSent({ stage: 'Won' }, NOW), null);
check('Lost has no outreach step', planOutreachSent({ stage: 'Lost' }, NOW), null);
check(
  'note records human approval and follow-up date',
  planOutreachSent({ stage: 'New', follow_up_date: '' }, NOW).noteBody.includes('human-approved') &&
    planOutreachSent({ stage: 'New', follow_up_date: '' }, NOW).noteBody.includes('2026-12-30'),
  true,
);

console.log(`Workflow eval: ${passed}/${passed + failed} cases passed.`);
if (failed > 0) process.exit(1);
