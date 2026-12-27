// End-to-end workflow loop for a lead: what should happen next, and what
// changes when a human approves an outreach draft and sends it themselves.
//
// Pure functions only (no Supabase, no API, no React), so the loop rules
// can be measured offline by evals/run-workflow-eval.mjs, the same way
// scoring and RAG retrieval are measured. The AI never sends anything:
// planOutreachSent() only describes the bookkeeping after the user has
// copied, edited, and sent a draft with their own hands.

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function daysUntil(dateString, now) {
  if (!dateString) return null;
  const target = startOfDay(new Date(dateString));
  if (Number.isNaN(target.getTime())) return null;
  return Math.round((target - startOfDay(now)) / DAY_MS);
}

// Local calendar date (YYYY-MM-DD) `days` after `now`. Built from local
// parts, not toISOString(), so the date never shifts across timezones.
export function datePlusDays(now, days) {
  const d = startOfDay(now);
  d.setDate(d.getDate() + days);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

// The one next step for this lead right now. First match wins:
// closed leads need nothing, an overdue/today follow-up beats stage
// advice, then each open stage has its own step.
export function nextAction(lead, now = new Date()) {
  if (!lead) return { key: 'none', label: 'No lead', detail: '' };
  if (lead.stage === 'Won') {
    return { key: 'none', label: 'Closed won', detail: 'No follow-up needed.' };
  }
  if (lead.stage === 'Lost') {
    return { key: 'none', label: 'Closed lost', detail: 'No follow-up needed.' };
  }
  const dueIn = daysUntil(lead.follow_up_date, now);
  if (dueIn !== null && dueIn < 0) {
    return {
      key: 'follow_up_overdue',
      label: 'Follow up now',
      detail: `Follow-up was due ${Math.abs(dueIn)} day${dueIn === -1 ? '' : 's'} ago.`,
    };
  }
  if (dueIn === 0) {
    return { key: 'follow_up_today', label: 'Follow up today', detail: 'Follow-up is due today.' };
  }
  if (lead.stage === 'Meeting') {
    return {
      key: 'confirm_meeting',
      label: 'Confirm the meeting',
      detail: 'Confirm the time and send a short agenda.',
    };
  }
  if (lead.stage === 'Replied') {
    return {
      key: 'reply_and_book',
      label: 'Reply and book a call',
      detail: 'They replied. Answer and propose a short call.',
    };
  }
  if (lead.stage === 'Contacted') {
    if (dueIn === null) {
      return {
        key: 'set_follow_up',
        label: 'Set a follow-up date',
        detail: 'Contacted, but no follow-up is scheduled.',
      };
    }
    return {
      key: 'wait_for_reply',
      label: 'Wait for a reply',
      detail: `Follow up on ${lead.follow_up_date} if there is no reply.`,
    };
  }
  return {
    key: 'generate_draft',
    label: 'Generate and approve a draft',
    detail: 'New lead. Generate a draft, edit it, send it yourself, then mark it sent.',
  };
}

// Bookkeeping for "I approved this draft and sent it myself":
// - a New lead moves to Contacted; later stages never move backwards
// - a follow-up is scheduled 3 days out (an existing date on a
//   Replied/Meeting lead is kept, it was set for a reason)
// - a timeline note records the human approval, so reply tracking has
//   a dated starting point. The draft text itself is not stored.
// Returns null for Won/Lost: there is no outreach step on a closed lead.
export function planOutreachSent(lead, now = new Date()) {
  if (!lead || lead.stage === 'Won' || lead.stage === 'Lost') return null;
  const patch = {};
  if (lead.stage === 'New') patch.stage = 'Contacted';
  const keepExisting =
    (lead.stage === 'Replied' || lead.stage === 'Meeting') && lead.follow_up_date;
  if (!keepExisting) patch.follow_up_date = datePlusDays(now, 3);
  return {
    patch,
    noteBody:
      'Outreach sent: human-approved draft sent by the user. ' +
      `Follow-up scheduled for ${patch.follow_up_date || lead.follow_up_date}.`,
  };
}
