'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLeads } from '../lib/useLeads';
import { supabase } from '../lib/supabaseClient';
import { STAGES } from '../lib/demoData';
import { nextAction, planOutreachSent } from '../lib/workflow';
import ScoreBadge from './ScoreBadge';

export default function LeadDetail({ leadId }) {
  const router = useRouter();
  const { mode, loading, leads, updateLead, deleteLead, addNote, getNotes } = useLeads();
  const [notes, setNotes] = useState([]);
  const [noteBody, setNoteBody] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState('');
  const [draftIsDemo, setDraftIsDemo] = useState(false);
  const [draftLoading, setDraftLoading] = useState(false);
  const [draftError, setDraftError] = useState('');
  const [copied, setCopied] = useState(false);
  const [markingSent, setMarkingSent] = useState(false);
  const [sentMessage, setSentMessage] = useState('');

  const lead = leads.find((item) => item.id === leadId);

  useEffect(() => {
    if (!lead || mode === 'loading') return;
    if (mode === 'live') {
      getNotes(leadId).then(setNotes).catch(() => setNotes([]));
    } else {
      setNotes(lead.notes || []);
    }
  }, [lead, mode, leadId, getNotes]);

  if (loading) return <p className="muted">Loading lead…</p>;
  if (!lead) {
    return (
      <div>
        <p>Lead not found.</p>
        <Link href="/leads" className="btn btn-ghost">
          Back to leads
        </Link>
      </div>
    );
  }

  async function handleStageChange(event) {
    setFormError('');
    try {
      await updateLead(lead.id, { stage: event.target.value });
    } catch (error) {
      setFormError(error.message);
    }
  }

  async function handleFollowUpChange(event) {
    setFormError('');
    try {
      await updateLead(lead.id, { follow_up_date: event.target.value || null });
    } catch (error) {
      setFormError(error.message);
    }
  }

  async function handleAddNote(event) {
    event.preventDefault();
    if (!noteBody.trim()) return;
    setSaving(true);
    setFormError('');
    try {
      const note = await addNote(lead.id, noteBody.trim());
      if (mode === 'live') {
        setNotes((prev) => [...prev, note]);
      }
      setNoteBody('');
    } catch (error) {
      setFormError(error.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!window.confirm('Delete this lead and its notes?')) return;
    setFormError('');
    try {
      await deleteLead(lead.id);
      router.push('/leads');
    } catch (error) {
      setFormError(error.message);
    }
  }

  async function handleGenerateDraft() {
    setDraftLoading(true);
    setDraftError('');
    setCopied(false);
    try {
      let token = null;
      if (supabase) {
        const { data } = await supabase.auth.getSession();
        token = data.session?.access_token || null;
      }
      const response = await fetch('/api/ai/draft', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ leadId: lead.id }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || 'Could not generate a draft.');
      setDraft(json.draft);
      setDraftIsDemo(Boolean(json.demo));
    } catch (error) {
      setDraftError(error.message);
    } finally {
      setDraftLoading(false);
    }
  }

  // Human approval gate: the user copied, edited, and sent the draft
  // themselves. This only records that fact: stage, follow-up date, and
  // a timeline note (lib/workflow.js decides the exact bookkeeping).
  async function handleMarkSent() {
    const plan = planOutreachSent(lead);
    if (!plan) return;
    setMarkingSent(true);
    setDraftError('');
    try {
      if (Object.keys(plan.patch).length > 0) {
        await updateLead(lead.id, plan.patch);
      }
      const note = await addNote(lead.id, plan.noteBody);
      if (mode === 'live') {
        setNotes((prev) => [...prev, note]);
      }
      setDraft('');
      setCopied(false);
      setSentMessage('Marked as sent. Stage, follow-up date, and timeline note updated.');
    } catch (error) {
      setDraftError(error.message);
    } finally {
      setMarkingSent(false);
    }
  }

  async function handleCopyDraft() {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
    } catch {
      setDraftError('Could not copy. Select the draft text manually.');
    }
  }

  return (
    <div>
      <Link href="/leads" className="muted">
        ← Back to leads
      </Link>
      <h1>{lead.name}</h1>
      <p className="sub">
        {lead.company}
        {lead.city ? `, ${lead.city}` : ''}
      </p>
      {formError ? <p className="error">{formError}</p> : null}

      <div className="detail-grid">
        <section className="form-card">
          <h2>Details</h2>
          <p>
            <strong>Source:</strong> {lead.source || 'Other'}
          </p>
          <p>
            <strong>Service needed:</strong> {lead.service_needed || '—'}
          </p>
          <p>
            <strong>Email:</strong> {lead.email || '—'}
          </p>
          <p>
            <strong>Phone:</strong> {lead.phone || '—'}
          </p>
          <label className="field">
            <span>Stage</span>
            <select className="select" value={lead.stage} onChange={handleStageChange}>
              {STAGES.map((stage) => (
                <option key={stage} value={stage}>
                  {stage}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Follow-up date</span>
            <input
              className="input"
              type="date"
              value={lead.follow_up_date || ''}
              onChange={handleFollowUpChange}
            />
          </label>
          <p>
            <strong>Priority:</strong> <ScoreBadge lead={lead} showReason />
          </p>
          <p>
            <strong>Next action:</strong> {nextAction(lead).label}
            {nextAction(lead).detail ? (
              <span className="muted"> — {nextAction(lead).detail}</span>
            ) : null}
          </p>
          <button className="btn btn-danger" onClick={handleDelete}>
            Delete lead
          </button>
        </section>

        <section className="form-card">
          <h2>AI outreach draft</h2>
          <p className="muted">
            Generate a short personalized draft from this lead. You copy, edit,
            and send it yourself. The AI never sends a message.
          </p>
          {draftError ? <p className="error">{draftError}</p> : null}
          {sentMessage ? <p className="muted">{sentMessage}</p> : null}
          {draft ? (
            <div>
              {draftIsDemo ? (
                <p className="demo-tag">Demo draft — AI is not configured.</p>
              ) : null}
              <p className="draft-box">{draft}</p>
              <button className="btn btn-ghost" onClick={handleCopyDraft}>
                {copied ? 'Copied' : 'Copy draft'}
              </button>{' '}
              {planOutreachSent(lead) ? (
                <button
                  className="btn btn-primary"
                  onClick={handleMarkSent}
                  disabled={markingSent}
                >
                  {markingSent ? 'Saving…' : 'I sent this — mark sent'}
                </button>
              ) : null}
            </div>
          ) : null}
          <button
            className="btn btn-primary"
            onClick={handleGenerateDraft}
            disabled={draftLoading}
            style={{ marginTop: draft ? '12px' : '0' }}
          >
            {draftLoading ? 'Generating…' : 'Generate draft'}
          </button>
        </section>

        <section className="form-card">
          <h2>Notes</h2>
          {notes.length === 0 ? (
            <p className="muted">No notes yet.</p>
          ) : (
            notes.map((note) => (
              <div key={note.id} className="note">
                <p>{note.body}</p>
                <span className="muted">
                  {note.created_at ? new Date(note.created_at).toLocaleString() : ''}
                </span>
              </div>
            ))
          )}
          <form onSubmit={handleAddNote} className="note-form">
            <textarea
              className="input"
              rows={3}
              value={noteBody}
              onChange={(event) => setNoteBody(event.target.value)}
              placeholder="Add a note, for example what was discussed and what to do next…"
              required
            />
            <button className="btn btn-primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Add note'}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
