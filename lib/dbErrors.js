// Friendly messages for database errors on lead writes.
//
// Why this exists: the unique indexes in supabase/schema.sql are the
// hard guarantee against duplicate leads, but when Postgres stops a
// duplicate it reports raw SQL, e.g. 'duplicate key value violates
// unique constraint "leads_owner_email_unique_idx"'. That is correct
// and useless to the person typing. This pure module turns that one
// expected error (SQLSTATE 23505 on our two indexes) into the same
// plain wording the app guard uses, and passes every other error
// through unchanged so real problems stay visible. Pure (no React, no
// Supabase) so evals can measure it offline: see
// evals/run-db-errors-eval.mjs.

const DUPLICATE_MESSAGES = {
  leads_owner_email_unique_idx:
    'A lead with this email already exists. ' +
    'Open that lead instead of adding a duplicate.',
  leads_owner_phone_unique_idx:
    'A lead with this phone already exists. ' +
    'Open that lead instead of adding a duplicate.',
};

// error is a Supabase/Postgres error object ({ code, message, details })
// or null. Returns the message to show; fallback covers a missing error.
export function friendlyLeadDbError(error, fallback = 'Could not save the lead.') {
  if (!error) return fallback;
  const text = `${error.message || ''} ${error.details || ''}`;
  if (error.code === '23505' || /duplicate key/i.test(text)) {
    for (const [indexName, message] of Object.entries(DUPLICATE_MESSAGES)) {
      if (text.includes(indexName)) return message;
    }
    // A unique violation we do not recognise is still a duplicate of
    // something; say so plainly instead of showing raw SQL.
    if (error.code === '23505') {
      return 'That lead already exists. Open the existing lead instead of adding a duplicate.';
    }
  }
  return error.message || fallback;
}
