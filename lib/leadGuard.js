// Pure data-reliability guard for lead writes.
//
// Why this exists: createLead/updateLead used to send whatever fields the
// caller passed straight to Supabase (or demo state). That allowed three
// quiet data problems: the same person entered twice (email typed with
// different case/spacing, phone as +92... once and 03... next time),
// untrimmed/invalid values reaching the database, and unexpected fields
// (id, owner_id, created_at) riding along in a patch. This module is the
// single checkpoint every lead write passes through, in live and demo
// mode alike. It is pure (no React, no Supabase) so evals can measure it
// offline: see evals/run-lead-guard-eval.mjs.
//
// Honest limit: the duplicate check runs against the leads already loaded
// in the browser, so it stops the normal double-entry case. Two tabs (or
// two devices) submitting at the same moment could still both pass; the
// hard guarantee would be a unique index in Postgres, which is a separate
// schema step.

export const LEAD_STAGES = ['New', 'Contacted', 'Replied', 'Meeting', 'Won', 'Lost'];

// Only these columns may ever be written by the app. Everything else
// (id, owner_id, created_at, notes) is owned by the database or the UI.
const WRITABLE_FIELDS = [
  'name',
  'company',
  'city',
  'source',
  'stage',
  'service_needed',
  'email',
  'phone',
  'follow_up_date',
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

// Digits only, international prefix folded: "+92 300 1234567",
// "0092-300-1234567" and "0300 1234567" must compare as the same number.
// Local numbers keep their leading 0 here; phonesMatch() handles the
// local-vs-international comparison via the last 10 digits.
export function normalizePhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  return digits;
}

export function phonesMatch(a, b) {
  const left = normalizePhone(a);
  const right = normalizePhone(b);
  if (!left || !right) return false;
  if (left === right) return true;
  // +92 300 1234567 (923001234567) vs 0300 1234567 (03001234567):
  // the subscriber part (last 10 digits) is identical.
  return left.length >= 10 && right.length >= 10 && left.slice(-10) === right.slice(-10);
}

function cleanField(field, value) {
  if (field === 'follow_up_date') {
    if (value === null || value === undefined || value === '') return null;
    const date = String(value).trim();
    if (!DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
      throw new Error('Follow-up date must be a valid date (YYYY-MM-DD).');
    }
    return date;
  }
  const text = String(value ?? '').trim();
  if (field === 'email') {
    const email = normalizeEmail(text);
    if (email && !EMAIL_RE.test(email)) {
      throw new Error('That email address does not look valid.');
    }
    return email;
  }
  if (field === 'phone' && text && normalizePhone(text).length < 7) {
    throw new Error('That phone number looks too short.');
  }
  if (field === 'stage' && !LEAD_STAGES.includes(text)) {
    throw new Error(`Stage must be one of: ${LEAD_STAGES.join(', ')}.`);
  }
  return text;
}

// Full lead for creation: whitelisted fields only, trimmed, validated,
// defaults applied the same way the database defaults would.
export function cleanLeadFields(fields = {}) {
  const cleaned = {};
  for (const field of WRITABLE_FIELDS) {
    if (field in fields) cleaned[field] = cleanField(field, fields[field]);
  }
  if (!cleaned.name) throw new Error('Lead name is required.');
  cleaned.company = cleaned.company || '';
  cleaned.city = cleaned.city || '';
  cleaned.source = cleaned.source || 'Other';
  cleaned.stage = cleaned.stage || 'New';
  cleaned.service_needed = cleaned.service_needed || '';
  cleaned.email = cleaned.email || '';
  cleaned.phone = cleaned.phone || '';
  cleaned.follow_up_date = cleaned.follow_up_date ?? null;
  return cleaned;
}

// Partial patch for updates: same whitelist and validation, but only the
// fields the caller actually sent. An empty patch is a caller bug.
export function cleanLeadPatch(patch = {}) {
  const cleaned = {};
  for (const field of WRITABLE_FIELDS) {
    if (field in patch) cleaned[field] = cleanField(field, patch[field]);
  }
  if (Object.keys(cleaned).length === 0) {
    throw new Error('Nothing to update: no writable lead fields were sent.');
  }
  if ('name' in cleaned && !cleaned.name) {
    throw new Error('Lead name cannot be empty.');
  }
  return cleaned;
}

// First existing lead that is the same person as the candidate, matched
// on email first, then phone. Empty email/phone never match (many leads
// legitimately have neither). excludeId skips the lead being edited.
export function findDuplicateLead(leads, candidate, excludeId = null) {
  const email = normalizeEmail(candidate?.email);
  const phone = candidate?.phone || '';
  const others = (leads || []).filter((lead) => lead.id !== excludeId);
  if (email) {
    const byEmail = others.find((lead) => normalizeEmail(lead.email) === email);
    if (byEmail) return { lead: byEmail, matchedOn: 'email' };
  }
  if (normalizePhone(phone)) {
    const byPhone = others.find((lead) => phonesMatch(lead.phone, phone));
    if (byPhone) return { lead: byPhone, matchedOn: 'phone' };
  }
  return null;
}

export function assertNoDuplicateLead(leads, candidate, excludeId = null) {
  const duplicate = findDuplicateLead(leads, candidate, excludeId);
  if (!duplicate) return;
  const { lead, matchedOn } = duplicate;
  const who = lead.company ? `${lead.name} (${lead.company})` : lead.name;
  throw new Error(
    `A lead with this ${matchedOn} already exists: ${who}. ` +
      'Open that lead instead of adding a duplicate.',
  );
}
