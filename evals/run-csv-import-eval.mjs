// Golden-case eval for lib/csvImport.js (client integration: CSV import).
// Run: node evals/run-csv-import-eval.mjs  (also part of `npm run eval`)
// Exits non-zero if any case disagrees. Cases pin: quoted-field parsing,
// header aliases, guard validation on imported rows, duplicate skipping
// (against existing leads and inside the file), and the row cap.

import { MAX_IMPORT_ROWS, parseCsv, planCsvImport } from '../lib/csvImport.js';

const existing = [
  { id: 'a', name: 'Ahmed Khan', company: 'Khan Textiles', email: 'ahmed@example.com', phone: '+92 300 1234567' },
  { id: 'b', name: 'Sara Malik', company: 'Malik Interiors', email: '', phone: '' },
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

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertThrows(fn, part) {
  try {
    fn();
  } catch (error) {
    assert(error.message.includes(part), `expected error containing "${part}", got "${error.message}"`);
    return;
  }
  throw new Error(`expected an error containing "${part}", but nothing was thrown`);
}

check('basic import maps columns and defaults source/stage', () => {
  const plan = planCsvImport('name,company,email\nBilal Raza,Raza Foods,bilal@example.com\n', existing);
  assert(plan.toImport.length === 1 && plan.skipped.length === 0, JSON.stringify(plan));
  const lead = plan.toImport[0].lead;
  assert(lead.name === 'Bilal Raza' && lead.source === 'CSV Import' && lead.stage === 'New', JSON.stringify(lead));
  assert(plan.toImport[0].row === 2, 'row number should be spreadsheet row 2');
});

check('quoted fields keep commas, doubled quotes and line breaks', () => {
  const rows = parseCsv('name,company\n"Raza, Bilal","Raza ""Foods""\nLahore"\n');
  assert(rows[1][0] === 'Raza, Bilal', rows[1][0]);
  assert(rows[1][1] === 'Raza "Foods"\nLahore', rows[1][1]);
});

check('CRLF, BOM and missing final newline parse cleanly', () => {
  const plan = planCsvImport('\uFEFFname,email\r\nBilal,bilal@example.com', existing);
  assert(plan.toImport.length === 1, JSON.stringify(plan));
});

check('header aliases from real exports are recognised', () => {
  const plan = planCsvImport(
    'Full Name,Organization,Email Address,Mobile Number,Lead Source,Status\n' +
      'Bilal Raza,Raza Foods,BILAL@example.com,0300 9998887,HubSpot,contacted\n',
    existing,
  );
  const lead = plan.toImport[0].lead;
  assert(lead.company === 'Raza Foods' && lead.email === 'bilal@example.com', JSON.stringify(lead));
  assert(lead.phone === '0300 9998887' && lead.source === 'HubSpot' && lead.stage === 'Contacted', JSON.stringify(lead));
});

check('unknown columns are ignored, first repeated header wins', () => {
  const plan = planCsvImport('name,notes,name\nBilal,call later,Wrong Name\n', existing);
  assert(plan.toImport[0].lead.name === 'Bilal', JSON.stringify(plan.toImport[0].lead));
});

check('duplicate email against existing lead is skipped with reason', () => {
  const plan = planCsvImport('name,email\nAhmed Again, AHMED@example.com \n', existing);
  assert(plan.toImport.length === 0 && plan.skipped.length === 1, JSON.stringify(plan));
  assert(plan.skipped[0].reason.includes('Duplicate email'), plan.skipped[0].reason);
  assert(plan.skipped[0].reason.includes('Ahmed Khan'), plan.skipped[0].reason);
});

check('duplicate phone in local format is skipped', () => {
  const plan = planCsvImport('name,phone\nAhmed Again,0300 1234567\n', existing);
  assert(plan.toImport.length === 0, JSON.stringify(plan));
  assert(plan.skipped[0].reason.includes('Duplicate phone'), plan.skipped[0].reason);
});

check('same person twice inside one file imports once', () => {
  const plan = planCsvImport(
    'name,email\nBilal,bilal@example.com\nBilal Raza,bilal@example.com\n',
    existing,
  );
  assert(plan.toImport.length === 1 && plan.skipped.length === 1, JSON.stringify(plan));
  assert(plan.skipped[0].row === 3, 'second copy is spreadsheet row 3');
});

check('empty email and phone never count as duplicates', () => {
  const plan = planCsvImport('name\nSara Clone\nAnother Sara\n', existing);
  assert(plan.toImport.length === 2 && plan.skipped.length === 0, JSON.stringify(plan));
});

check('invalid rows are skipped, valid neighbours still import', () => {
  const plan = planCsvImport(
    'name,email,stage\nGood One,good@example.com,New\nBad Email,not-an-email,New\nBad Stage,bad@example.com,Qualified\n,noname@example.com,New\n',
    existing,
  );
  assert(plan.toImport.length === 1, JSON.stringify(plan));
  assert(plan.skipped.length === 3, JSON.stringify(plan.skipped));
  assert(plan.skipped.map((s) => s.row).join(',') === '3,4,5', JSON.stringify(plan.skipped));
});

check('follow-up date column is validated by the guard', () => {
  const plan = planCsvImport(
    'name,Follow-up Date\nBilal,2027-01-15\nBad Date,15/01/2027\n',
    existing,
  );
  assert(plan.toImport.length === 1 && plan.toImport[0].lead.follow_up_date === '2027-01-15', JSON.stringify(plan));
  assert(plan.skipped.length === 1, JSON.stringify(plan.skipped));
});

check('blank rows are ignored, not counted as skipped', () => {
  const plan = planCsvImport('name,email\nBilal,bilal@example.com\n\n,\n', existing);
  assert(plan.toImport.length === 1 && plan.skipped.length === 0, JSON.stringify(plan));
});

check('file without a name column is rejected as a whole', () => {
  assertThrows(() => planCsvImport('company,email\nRaza Foods,x@example.com\n', existing), 'no name column');
});

check('empty file and header-only file are rejected', () => {
  assertThrows(() => planCsvImport('', existing), 'empty');
  assertThrows(() => planCsvImport('name,email\n', existing), 'no lead rows');
});

check('unclosed quote is rejected instead of importing garbage', () => {
  assertThrows(() => planCsvImport('name\n"Bilal\n', existing), 'unclosed quote');
});

check(`more than ${MAX_IMPORT_ROWS} rows is rejected with split guidance`, () => {
  const lines = ['name,email'];
  for (let i = 0; i < MAX_IMPORT_ROWS + 1; i += 1) lines.push(`Lead ${i},lead${i}@example.com`);
  assertThrows(() => planCsvImport(lines.join('\n'), existing), 'split the file');
});

console.log(`\nCSV import eval: ${passed}/${passed + failed} passed`);
if (failed > 0) process.exit(1);
