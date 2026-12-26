// Pure retrieval helpers for the AI chat (RAG v1): aggregate summary,
// keyword retrieval over the user's own leads, and prompt formatting.
// No Supabase, no env vars, no network — kept separate from lib/aiServer.js
// so evals/run-rag-eval.mjs can import and measure this layer offline,
// without a Gemini key. lib/aiServer.js re-exports these, so route imports
// are unchanged.

// Small aggregate summary, always included in the chat prompt so aggregate
// questions ("how many leads do I have?") work even when no lead matches a
// keyword.
export function summarizeLeads(leads) {
  const counts = {};
  leads.forEach((lead) => {
    counts[lead.stage] = (counts[lead.stage] || 0) + 1;
  });
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const overdue = leads.filter(
    (lead) =>
      lead.follow_up_date &&
      lead.stage !== 'Won' &&
      lead.stage !== 'Lost' &&
      new Date(lead.follow_up_date) < today,
  ).length;
  return { total: leads.length, counts, overdue };
}

const STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'do', 'does', 'did', 'what',
  'which', 'who', 'whom', 'how', 'many', 'much', 'show', 'list', 'tell',
  'me', 'my', 'i', 'we', 'you', 'of', 'for', 'to', 'in', 'on', 'at', 'and',
  'or', 'any', 'all', 'have', 'has', 'there', 'about', 'lead', 'leads',
]);

// v1 retrieval: keyword/text matching over the user's own data. No vector
// embeddings in v1; that is a possible future upgrade, not part of this
// version. Terms are matched against name, company, city, service needed,
// stage, source, and note text. A few intent words get a boost: "follow-up"
// favours leads with a follow-up date, "overdue" favours overdue leads.
export function retrieveRelevant(leads, question, limit = 6) {
  const terms = (question || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((term) => term.length > 2 && !STOPWORDS.has(term));
  const wantsFollowUp = /follow[- ]?up/.test((question || '').toLowerCase());
  const wantsOverdue = /overdue|late|missed/.test((question || '').toLowerCase());
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const scored = leads.map((lead) => {
    const haystack = [
      lead.name,
      lead.company,
      lead.city,
      lead.service_needed,
      lead.stage,
      lead.source,
      ...(lead.notes || []).map((note) => note.body),
    ]
      .join(' ')
      .toLowerCase();
    let score = 0;
    terms.forEach((term) => {
      if (haystack.includes(term)) score += 1;
    });
    if (
      wantsFollowUp &&
      lead.follow_up_date &&
      lead.stage !== 'Won' &&
      lead.stage !== 'Lost'
    ) {
      score += 2;
    }
    if (
      wantsOverdue &&
      lead.follow_up_date &&
      lead.stage !== 'Won' &&
      lead.stage !== 'Lost' &&
      new Date(lead.follow_up_date) < today
    ) {
      score += 3;
    }
    return { lead, score };
  });

  return scored
    .filter((item) => item.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        new Date(b.lead.created_at) - new Date(a.lead.created_at),
    )
    .slice(0, limit)
    .map((item) => item.lead);
}

export function formatLeadForPrompt(lead) {
  const notes = (lead.notes || []).map((note) => `- ${note.body}`).join('\n');
  return [
    `${lead.name} (${lead.company || 'no company'}${lead.city ? `, ${lead.city}` : ''})`,
    `Stage: ${lead.stage}, source: ${lead.source || 'Other'}, service needed: ${lead.service_needed || 'not recorded'}`,
    lead.follow_up_date ? `Follow-up date: ${lead.follow_up_date}` : 'No follow-up date set',
    notes ? `Notes:\n${notes}` : 'No notes',
  ].join('\n');
}
