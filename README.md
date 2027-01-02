# LeadFlow CRM

A small CRM for tracking leads from first contact to won. Built with Next.js
(App Router), React, plain CSS, and Supabase (Postgres + Auth + Row Level
Security). No heavy UI dependencies, so a free Vercel deploy stays simple.

## What it does

- Dashboard with total leads and per-stage counts, plus recent leads.
- Leads list with search and stage/source filters, an add-lead form, and
  CSV import: bring leads in from a spreadsheet or another CRM export
  (header row with at least a name column; company, city, source, stage,
  service needed, email, phone, and follow-up date are picked up when
  present, including common export header names like "Email Address" or
  "Mobile Number"). Duplicates and invalid rows are skipped and reported
  by spreadsheet row number, never imported twice.
- Inbound webhook intake planning (`lib/webhookIntake.js`): generic
  form/webhook JSON and HubSpot contact payloads are mapped to leads,
  cleaned and duplicate-checked by the same lead guard, with an
  idempotency key per event so a retried delivery cannot create twins.
  The HTTP route is live in code (`POST /api/webhooks/leads`): the sender
  presents a per-owner secret header, Postgres stores only its SHA-256
  hash and resolves it to the owner, and a delivery ledger plus the
  unique indexes stop retries creating duplicates. It accepts nothing
  until the owner runs the webhook migration and creates an endpoint
  row (see `supabase/migrations/2027-01-02-webhook-endpoints.sql`); a
  settings UI for creating endpoints is a later slice.
- Pipeline kanban with 6 stages: New, Contacted, Replied, Meeting, Won, Lost.
  Move a lead with its stage dropdown.
- Lead detail page with contact info, stage, follow-up date, notes, and delete.
- Email sign-up and log-in via Supabase Auth.
- AI Assistant on the dashboard: ask about your own leads, and the answer
  comes only from your leads and notes (RAG v1, see below).
- AI outreach drafts on the lead detail page: a short personalized draft
  you copy, edit, and send yourself. The AI never sends a message.
- Workflow loop: every lead shows its one next action (follow up, reply
  and book, confirm the meeting, and so on, from `lib/workflow.js`).
  After sending a draft yourself, "I sent this — mark sent" records the
  human approval: a New lead moves to Contacted, a follow-up is scheduled
  3 days out, and a dated timeline note starts reply tracking. Later
  stages never move backwards, and closed leads have no outreach step.
- Rule-based lead scoring: every lead shows a Hot, Warm, or Cold badge with
  a one-line reason, computed from stage, follow-up date, and note recency.
  No API call is involved, so scoring works in demo mode too.
- Demo mode: a logged-out visitor, or an app without Supabase configured,
  sees clearly labelled demo data (12 sample leads). Demo changes are local
  only and are not saved. A logged-in user sees and manages only their own
  leads, enforced by Row Level Security.

## Architecture

```mermaid
flowchart LR
    subgraph Capture["Lead capture"]
        FORM["Add-lead form"]
        CSV["CSV import<br/>lib/csvImport.js"]
        WH["Webhook route<br/>app/api/webhooks/leads<br/>hashed secret + delivery ledger"]
    end
    GUARD["Lead guard<br/>lib/leadGuard.js<br/>whitelist + validation + dedupe"]
    DB[("Supabase Postgres<br/>leads + lead_notes<br/>RLS per owner + unique indexes")]
    subgraph Product["Pipeline"]
        SCORE["Rule-based scoring<br/>lib/scoring.js"]
        FLOW["Workflow loop<br/>lib/workflow.js<br/>next action + human-approved mark-sent"]
        BOARD["Dashboard / leads / kanban"]
    end
    subgraph AI["AI layer (server-only)"]
        RET["RAG retrieval<br/>lib/retrieval.js"]
        GEM["Gemini via app/api/ai/*<br/>key never in browser"]
    end
    FORM --> GUARD
    CSV --> GUARD
    WH --> GUARD
    GUARD --> DB
    DB --> BOARD
    DB --> SCORE
    DB --> FLOW
    DB --> RET --> GEM
    FLOW -. "draft copied and sent by the human;<br/>AI never sends" .-> BOARD
```

Every write path funnels through the same guard, so a lead typed into
the form, imported from CSV, or planned from a webhook payload gets
identical validation and duplicate rules. The database adds the hard
guarantee behind the guard: per-owner unique indexes on email and
phone (see the database-reliability note under Evals).

## Proof pillars (honest status)

| Pillar | Status | Evidence in this repo |
| --- | --- | --- |
| End-to-end workflow | Working, human-gated | Capture (form/CSV) -> scoring badge -> AI draft -> human sends -> mark-sent records approval, stage + follow-up update (`lib/workflow.js`, 21-case eval). No automatic email sending or reply detection yet. |
| Auth | Working | Supabase Auth email login; Row Level Security scopes every row to its owner; demo mode is labelled and saves nothing. Roles (owner/member) not built yet. |
| Payments | Not started | Stripe test-mode checkout is planned and will be labelled test mode; it waits on a free Stripe test account. No revenue claims anywhere. |
| Database reliability | Working | Write guard on every path (22-case eval), per-owner unique indexes in `supabase/schema.sql` + migration for existing databases, friendly duplicate errors (9-case eval). |
| Evals | Working | 8 golden evals, 150 cases total, `npm run eval` (table below). |
| Client integrations | Partial | CSV import from spreadsheet/CRM exports (16-case eval); webhook intake for generic + HubSpot payloads with idempotency keys (18-case eval) behind `POST /api/webhooks/leads` (hashed per-owner secret, delivery ledger, 16-case route eval; needs the migration + an endpoint row before it accepts leads). Live HubSpot sync is next. |

## Eval results

All numbers come from the golden sets in `evals/`; dataset sizes are
stated so the strength of each claim is visible. Run them with
`npm run eval`.

| Eval | What it measures | Cases | Result |
| --- | --- | ---: | --- |
| Scoring | Hot/Warm/Cold rule compliance, incl. boundaries | 30 | 30/30 |
| RAG retrieval | Which leads reach the AI prompt (top-1, recall, exclusions) | 18 questions / 8 fixture leads | 18/18, top-1 18/18, recall 26/26, 0 exclusions |
| Workflow loop | Next-action rules + mark-sent bookkeeping | 21 | 21/21 |
| Lead guard | Whitelist, validation, duplicate matching | 22 | 22/22 |
| CSV import | Parsing, header aliases, duplicate skipping, row cap | 16 | 16/16 |
| DB errors | Postgres duplicate errors -> plain wording | 9 | 9/9 |
| Webhook intake | Payload mapping, dedupe, stage safety, idempotency | 18 | 18/18 |
| Webhook route | Secret header, batch cap, outcome -> HTTP status | 16 | 16/16 |

Honest scope: these are deterministic spec-compliance evals over
synthetic fixtures, not ML accuracy and not live-user metrics. They
exist so behaviour changes show up as a failing case in the same commit
that changes a rule.

## Routes

- `/` — dashboard with stats and recent leads
- `/leads` — leads list, search, filters, add-lead form
- `/leads/[id]` — lead detail with notes and follow-up date
- `/pipeline` — kanban board across the 6 stages
- `/login` — log in
- `/signup` — sign up
- `/api/ai/chat` — server-only AI Assistant route (answers from your own leads)
- `/api/ai/draft` — server-only outreach draft route (one lead at a time)
- `POST /api/webhooks/leads` — inbound lead webhook (secret header required)

## Setup (honest steps, nothing hidden)

### 1. Install and run locally

```bash
npm install
npm run dev
```

Open http://localhost:3000. Without Supabase env vars, the app runs in demo
mode.

### 2. Create a Supabase project

1. Create a free project at Supabase (your own account, your own project).
2. Open the Supabase dashboard: SQL Editor, new query.
3. Paste the whole contents of `supabase/schema.sql` and run it. This creates
   the `leads` and `lead_notes` tables with Row Level Security policies so
   each user can only select, insert, update, and delete their own rows.
4. In Supabase: Project Settings, API, copy the Project URL and the anon
   public key. The anon key is designed to be public. Never put the
   service_role key in this app, in env vars, or in the repo.

### 3. Configure the app

```bash
cp .env.example .env.local
```

Fill in your own two values in `.env.local`:

```bash
NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key-here
```

`.env.local` is gitignored. `.env.example` contains placeholders only and no
real credentials. If Supabase Auth email confirmation is on (the default),
new accounts must confirm by email before they can log in; the sign-up page
says so after registration.

### 3b. Enable AI (optional, free tier)

The AI features need a free Gemini key, and only on the server:

1. Get a free key from Google AI Studio (your own Google account).
2. Locally, add it to `.env.local` as `GEMINI_API_KEY=your-key-here`.
3. On Vercel, add the same variable in Project Settings, Environment
   Variables, for Production, then redeploy.
4. Never share the key in chat, never put it in the repo, and never use a
   `NEXT_PUBLIC_` variable for it. Only the `app/api/ai/*` server routes
   read it.

Without a key, the app still works: the chat panel returns clearly labelled
demo answers and the draft button returns a clearly labelled demo draft.
Scoring needs no key at all.

### 4. Deploy on Vercel

1. Push this repo to GitHub and import it in Vercel (your own accounts).
2. In the Vercel project settings, add the same two environment variables
   (`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`) with your
   own values, plus `GEMINI_API_KEY` if you want the AI features live.
3. Deploy. No other settings are needed.

## Project structure

```text
app/                  Next.js App Router pages (dashboard, leads, pipeline, auth)
app/leads/[id]/       Lead detail route (server wrapper + client detail view)
app/api/ai/           Server-only AI routes (chat, draft) — the only place
                      that reads GEMINI_API_KEY
components/           Navbar, lead card, demo banner, lead detail, AI chat,
                      score badge
lib/                  Supabase client, demo data, leads hook (live + demo
                      modes), rule-based scoring, pure RAG retrieval
                      (lib/retrieval.js), pure workflow loop
                      (lib/workflow.js), lead write guard
                      (lib/leadGuard.js), CSV import planner
                      (lib/csvImport.js), server-only AI helpers
supabase/schema.sql   Tables + Row Level Security policies
```

## How the AI layer works (honest version)

- **AI Assistant (RAG v1):** the browser sends the question plus the user's
  Supabase access token to `/api/ai/chat`. The route validates the token
  with `supabase.auth.getUser`, then queries leads and notes as that user,
  so Row Level Security limits reads to their own rows. Retrieval in v1 is
  keyword/text matching over the user's own data, plus a small aggregate
  summary (totals, per-stage counts, overdue follow-ups). Gemini
  (gemini-3.8-flash, via server-side REST fetch) answers only from that
  retrieved data, names the leads it used, and says plainly when the data
  does not contain the answer. Vector embeddings are a possible future
  upgrade, not part of v1.
- **Outreach drafts:** `/api/ai/draft` validates the token, fetches that
  one lead as the user (RLS), and asks Gemini for a short personalized
  English draft. The draft is returned for the user to copy, edit, and send.
  The AI never sends any message.
- **Lead scoring:** deterministic rules in `lib/scoring.js` (stage,
  follow-up date, note recency). It is not model-judged and needs no key.
- **Demo behavior:** logged out, or no `GEMINI_API_KEY` configured, means
  clearly labelled demo answers and demo drafts instead of a failure.
  Demo data never leaves the demo: it is only used to illustrate the UI.

## Evals

Lead scoring behaviour is measured, not assumed:

```bash
npm run eval
```

`evals/scoring.golden.json` holds 30 labelled cases covering every scoring
rule and its boundaries (follow-up due today / in 3 days / in 4 days, note
exactly 7 vs 8 days old, Won/Lost overriding overdue follow-ups, and so on).
`evals/run-evals.mjs` runs them against the real `scoreLead()` and reports
accuracy, per-class precision/recall, and a confusion matrix, exiting
non-zero on any disagreement.

Honest scope: scoring is deterministic and rule-based, so this is a
spec-compliance eval, not ML accuracy. The labels encode the intended
product behaviour; if a rule changes on purpose, the labels change in the
same commit and the diff shows exactly which behaviours moved. Current
result: 30/30 (Hot support 10, Warm 9, Cold 11).

RAG retrieval is measured the same way. `evals/rag.golden.json` holds 18
golden questions over 8 synthetic fixture leads (city/service/source/stage
matching, note search, overdue and follow-up intent, source limit, and
questions that must retrieve nothing). Each case pins the expected top
source, sources that must be retrieved, and sources that must not reach the
prompt. `evals/run-rag-eval.mjs` runs them against the real
`retrieveRelevant()` in `lib/retrieval.js` (extracted as a pure module so it
can be measured offline, no Gemini key needed) and reports top-1 source
accuracy, must-include recall, and exclusion violations. Current result:
18/18 cases, top-1 18/18, recall 26/26, 0 exclusion violations. Honest
scope: this measures which leads reach the prompt as sources, not Gemini's
final wording — that retrieval layer is where v1 prevents hallucinated
sources. It already caught one bug: Won/Lost leads could surface for
follow-up questions; the eval now pins that they never do.

The workflow loop is measured the same way. `evals/run-workflow-eval.mjs`
holds 21 golden cases for `lib/workflow.js`: every next-action rule
(including Won/Lost overriding an overdue follow-up) and the
mark-sent bookkeeping (New moves to Contacted with a follow-up 3 days
out, Replied/Meeting keep their stage and existing follow-up date,
closed leads return no plan). Current result: 21/21.

Data reliability is measured the same way. Every lead write (create and
update, live and demo) passes through `lib/leadGuard.js`: only whitelisted
columns are written, values are trimmed and validated (email shape, phone
length, stage list, follow-up date), and the same person cannot be added
twice — duplicates are matched on normalized email first, then phone, so
`+92 300 ...` and `0300 ...` count as one number. `evals/run-lead-guard-eval.mjs`
holds 22 golden cases for that guard. The browser check stops normal
double entry; Postgres unique indexes are the hard guarantee behind it,
so two tabs submitting at the same moment cannot both win. Fresh
installs get the indexes from `supabase/schema.sql`; an existing
database runs `supabase/migrations/2026-12-31-unique-lead-contact.sql`
once (it starts with duplicate-check queries to run first). When the
database stops a duplicate, `lib/dbErrors.js` turns the raw Postgres
error into the same plain wording as the guard, and
`evals/run-db-errors-eval.mjs` holds 9 golden cases for that mapping.
Current result: 9/9.

CSV import is measured the same way. `lib/csvImport.js` turns CSV text
into an import plan — rows safe to insert plus skipped rows with plain
reasons — and every planned row passes through the same lead guard, so
an imported lead gets the same validation and duplicate rules as one
typed into the form (including duplicates inside the file itself).
`evals/run-csv-import-eval.mjs` holds 16 golden cases: quoted fields
with commas and line breaks, export header aliases, duplicate skipping
by email and by local/international phone, invalid rows skipped while
valid neighbours import, and the 500-row-per-file cap. Current result:
16/16. Honest limits: notes are not imported, and files over 500 rows
must be split.

Webhook intake is measured the same way. `lib/webhookIntake.js` plans
one payload (or a HubSpot-style array) against existing leads: create,
skip as duplicate, or reject with a plain reason. Every planned lead
passes through the lead guard, stage words from outside can move a lead
forward to Meeting but never close it as Won/Lost, and each event gets
an idempotency key (external id first, then email, then phone) so
retried deliveries dedupe. `evals/run-webhook-intake-eval.mjs` holds 18
golden cases. Current result: 18/18. Honest limit: this is the planning
core only — signature verification and owner/workspace mapping belong
to the HTTP route slice, which is not live yet.

## Notes and limits

- Scoring and RAG retrieval have golden-dataset evals (`npm run eval`, see
  above). There is
  no email sending yet; drafts are copy-and-send by the user.
- Demo mode is a viewing aid, not a second database: nothing typed in demo
  mode is saved anywhere.
- If Supabase is configured but a table is missing (schema not run), lead
  operations will fail with a Supabase error shown on the page. Run
  `supabase/schema.sql` first.
