// Pure CSV import planning for leads (client integration pillar).
//
// Why this exists: leads usually arrive from somewhere else first — a
// spreadsheet, a HubSpot/Google Sheets export, a form tool. Typing them
// in one by one is where duplicates and typos creep in. This module
// turns CSV text into an import plan: rows that are safe to insert, and
// rows that are skipped with a plain reason (duplicate of an existing
// lead, duplicate inside the file itself, or invalid data). Nothing is
// written here; lib/useLeads.js inserts the planned rows in one batch.
//
// Every planned row passes through lib/leadGuard.js, so imported leads
// get exactly the same whitelist, trimming, validation, and duplicate
// rules as a lead typed into the form. Pure (no React, no Supabase) so
// evals can measure it offline: see evals/run-csv-import-eval.mjs.
//
// Honest limits: notes are not imported (there is no notes column), and
// one file is capped at MAX_IMPORT_ROWS rows so a huge export cannot
// freeze the tab or half-import. Split bigger files.

import { cleanLeadFields, findDuplicateLead, LEAD_STAGES } from './leadGuard.js';

export const MAX_IMPORT_ROWS = 500;

// Header names seen in real exports, mapped to LeadFlow columns. Headers
// are matched case-insensitively with spaces/underscores/hyphens folded,
// so "Email Address", "email_address" and "email-address" are one header.
const HEADER_ALIASES = {
  name: ['name', 'full name', 'contact name', 'contact', 'lead name'],
  company: ['company', 'company name', 'organization', 'organisation', 'business'],
  city: ['city', 'location'],
  source: ['source', 'lead source', 'original source'],
  stage: ['stage', 'status', 'pipeline stage', 'lead status'],
  service_needed: ['service needed', 'service', 'need', 'interest', 'service interest'],
  email: ['email', 'email address', 'e mail', 'work email'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'telephone', 'contact number'],
  follow_up_date: ['follow up date', 'follow up', 'next follow up', 'followup date'],
};

function normalizeHeader(header) {
  return String(header || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

const HEADER_TO_FIELD = {};
for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
  for (const alias of aliases) HEADER_TO_FIELD[normalizeHeader(alias)] = field;
}

// Small RFC 4180-style parser: quoted fields may contain commas, line
// breaks, and doubled quotes (""). Handles CRLF, a leading BOM, and a
// missing final newline. Returns an array of rows (arrays of strings).
export function parseCsv(text) {
  const input = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (inQuotes) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (inQuotes) throw new Error('That CSV has an unclosed quote. Check the file and try again.');
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function canonicalStage(value) {
  const wanted = String(value || '').trim().toLowerCase();
  if (!wanted) return '';
  return LEAD_STAGES.find((stage) => stage.toLowerCase() === wanted) || value;
}

// Plan one CSV import against the leads already in the app.
// Returns { toImport: [{ row, lead }], skipped: [{ row, reason }] }
// where `row` is the spreadsheet row number (header is row 1), so the
// user can find a skipped row in their file. Throws only when the file
// as a whole cannot be imported (no name column, empty, too big).
export function planCsvImport(text, existingLeads = []) {
  const rows = parseCsv(text).filter((row) => row.some((cell) => String(cell).trim() !== ''));
  if (rows.length === 0) throw new Error('That CSV file is empty.');

  const fields = rows[0].map((header) => HEADER_TO_FIELD[normalizeHeader(header)] || null);
  if (!fields.includes('name')) {
    throw new Error(
      'That CSV has no name column. Add a header row with at least: name, company, city, email, phone.',
    );
  }

  const dataRows = rows.slice(1);
  if (dataRows.length === 0) throw new Error('That CSV has a header row but no lead rows.');
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new Error(
      `That CSV has ${dataRows.length} lead rows. Import at most ${MAX_IMPORT_ROWS} at a time — split the file and import it in parts.`,
    );
  }

  const toImport = [];
  const skipped = [];
  // Duplicates are checked against existing leads AND rows already
  // planned from this file, so the same person twice in one export is
  // imported once and reported once.
  const known = [...(existingLeads || [])];

  dataRows.forEach((cells, index) => {
    const rowNumber = index + 2;
    const raw = {};
    fields.forEach((field, column) => {
      // First column wins if a header repeats; unknown columns ignored.
      if (field && !(field in raw)) raw[field] = cells[column] ?? '';
    });
    if ('stage' in raw) raw.stage = canonicalStage(raw.stage);
    if (!String(raw.source || '').trim()) raw.source = 'CSV Import';

    let lead;
    try {
      lead = cleanLeadFields(raw);
    } catch (error) {
      skipped.push({ row: rowNumber, reason: error.message });
      return;
    }
    const duplicate = findDuplicateLead(known, lead);
    if (duplicate) {
      const who = duplicate.lead.company
        ? `${duplicate.lead.name} (${duplicate.lead.company})`
        : duplicate.lead.name;
      skipped.push({
        row: rowNumber,
        reason: `Duplicate ${duplicate.matchedOn} — already have ${who}.`,
      });
      return;
    }
    toImport.push({ row: rowNumber, lead });
    known.push(lead);
  });

  return { toImport, skipped };
}
