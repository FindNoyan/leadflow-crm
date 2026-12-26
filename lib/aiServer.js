// Server-only helpers for the AI routes (app/api/ai/*). This file must never
// be imported by a client component: it reads the server env var
// GEMINI_API_KEY, which must never reach the browser. The browser only ever
// sends its own Supabase access token, and only to these routes.
//
// Security flow for every AI request:
// 1. The browser sends its Supabase access token in an Authorization header.
// 2. The route validates the token with supabase.auth.getUser(token). An
//    invalid or missing token means no live data access.
// 3. For live data, the route builds a Supabase client that sends the user's
//    token with every query, so the leads and lead_notes Row Level Security
//    policies apply: a user can only read their own rows. The service_role
//    key is never used anywhere in this app.

import { createClient } from '@supabase/supabase-js';
import { demoLeads } from './demoData';
import {
  summarizeLeads,
  retrieveRelevant,
  formatLeadForPrompt,
} from './retrieval';

// Re-exported so existing route imports from lib/aiServer keep working.
export { summarizeLeads, retrieveRelevant, formatLeadForPrompt };

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

// Validate a user's access token and return a Supabase client that queries
// as that user (RLS applies). Returns null when the token is missing,
// invalid, or Supabase is not configured.
export async function getUserClient(request) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
  if (!token || !supabaseUrl || !supabaseAnonKey) return null;

  const authClient = createClient(supabaseUrl, supabaseAnonKey);
  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data?.user) return null;

  const userClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  return { user: data.user, supabase: userClient };
}

// Fetch one user's leads with their notes, through RLS.
export async function fetchUserLeadsWithNotes(userClient) {
  const { data: leads, error } = await userClient
    .from('leads')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100);
  if (error || !leads) return [];
  const ids = leads.map((lead) => lead.id);
  if (ids.length === 0) return leads;
  const { data: notes } = await userClient
    .from('lead_notes')
    .select('*')
    .in('lead_id', ids)
    .order('created_at', { ascending: true });
  const byLead = {};
  (notes || []).forEach((note) => {
    if (!byLead[note.lead_id]) byLead[note.lead_id] = [];
    byLead[note.lead_id].push(note);
  });
  return leads.map((lead) => ({ ...lead, notes: byLead[lead.id] || [] }));
}

// Call Gemini with a plain server-side fetch. No new dependency. The key
// travels only in the x-goog-api-key header, never in a URL. Returns the
// generated text, or null when the key is missing or the call fails.
export async function callGemini(prompt) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  try {
    const response = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
        }),
      },
    );
    if (!response.ok) {
      // Diagnostic only: HTTP status + truncated error body. Never the
      // API key, the prompt, or any lead data.
      let detail = '';
      try {
        detail = (await response.text()).slice(0, 300);
      } catch {
        detail = '';
      }
      console.error('Gemini API error:', response.status, detail);
      return null;
    }
    const json = await response.json();
    const text = json?.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || '')
      .join('')
      .trim();
    return text || null;
  } catch (error) {
    // Diagnostic only: error name/message. Never the key or the prompt.
    console.error('Gemini API call failed:', error?.name, error?.message);
    return null;
  }
}

// Clearly labelled demo answers, used when there is no user token or no
// Gemini key. These come from the demo data only and never pretend to be
// model output.
export function demoChatAnswer(question, leads = demoLeads) {
  const q = (question || '').toLowerCase();
  const label = 'Demo answer — AI is not configured, so this comes from demo data, not from Gemini. ';
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const weekAhead = new Date(today);
  weekAhead.setDate(weekAhead.getDate() + 7);

  if (/follow[- ]?up/.test(q)) {
    const due = leads.filter((lead) => {
      if (!lead.follow_up_date) return false;
      const d = new Date(lead.follow_up_date);
      return d >= today && d <= weekAhead;
    });
    if (due.length === 0) {
      return `${label}No demo lead has a follow-up date in the next 7 days.`;
    }
    const names = due
      .map((lead) => `${lead.name} (${lead.company}, follow-up ${lead.follow_up_date})`)
      .join('; ');
    return `${label}These demo leads have a follow-up in the next 7 days: ${names}.`;
  }

  const summary = summarizeLeads(leads);
  const stageParts = Object.entries(summary.counts)
    .map(([stage, count]) => `${count} ${stage}`)
    .join(', ');
  return (
    `${label}You have ${summary.total} demo leads: ${stageParts}. ` +
    `${summary.overdue} have an overdue follow-up. ` +
    'Ask about follow-ups or a stage, or sign in with a configured Gemini key for full AI answers.'
  );
}

export function demoDraft(lead) {
  const name = lead?.name || 'there';
  const company = lead?.company ? ` at ${lead.company}` : '';
  const service = lead?.service_needed || 'your project';
  return {
    draft:
      `Hi ${name}, I came across your work${company} and wanted to reach out about ${service}. ` +
      `I help small businesses with work like this, and I would be glad to show you a short example of what it could look like for you. ` +
      `Would a 15-minute call this week work for you?`,
    demo: true,
  };
}
