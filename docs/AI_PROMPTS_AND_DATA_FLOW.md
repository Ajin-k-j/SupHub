# SupHub — AI Inputs, Context Retrieval & Expected Responses

This document details every AI feature in SupHub: what data is sent to Cloudflare Workers AI and Groq, what PII/bloat is stripped before any cloud call, and what response structure is expected.

---

## Pre-Cloud Sanitization (Applied to ALL AI Calls)
1. **HTML & Base64 Stripping (`strip_html()`)**: Strips `<script>`, `<style>`, `<img>`, and `data:image/...;base64,...` URIs before hashing, embedding, or LLM prompting.
2. **PII & Secret Redaction (`redact_pii_and_secrets()`)**: Redacts Bearer tokens, API keys (`sk-`, `gsk_`, `lsv2_`, etc.), `password`/`secret`/`api_key` assignments, emails, Luhn-valid credit cards, IPv4 addresses, and phone numbers.
3. **Injection & Bounds Check (`validate_user_query_and_history()`)**: Blocks prompt-injection patterns (HTTP `400`) and enforces `MAX_QUERY_CHARS=4000`, `MAX_HISTORY_TURNS=10`, `MAX_HISTORY_CHARS=12000`.

---

## 1. Ticket AI Analysis (`POST /api/tickets/{id}/ai-assist` — via **Sup AI** `Analyze`)
- **Inputs Sent to AI**:
  - **Ticket Fields**: `reference`, `priority`, `item_name`, `category`, `status`, `summary`, `description` (stripped & redacted, capped at 2,500 chars), and up to 10 `investigation_logs` (`[log_type] content`, capped at 400 chars each).
  - **Retrieved Context (Single-Pass Hybrid Search)**:
    - Embedded **once** (`item_name + category + summary + description[:400]`) using Cloudflare `@cf/baai/bge-small-en-v1.5` (`pooling: "cls"`).
    - **Related Major Events / Known Issues** (`doc_type="major_event"`, top 4, dense score `>= 0.75`).
    - **Related SOPs / Runbooks** (`doc_type="sop"`, top 4, dense score `>= 0.75`).
    - **Similar Historical & Active Tickets** (`doc_type="ticket"`, top 5, dense score `>= 0.70`, excluding current ticket).
- **Expected JSON Response**:
  - `summary`: 2–3 sentence incident summary.
  - `likely_root_causes`: list of root causes with inline citations (`[Ticket #REF]`, `[SOP: TITLE]`, `[Event: TITLE]`).
  - `diagnostic_steps`: ordered next steps.
  - `draft_update`: customer/IFS update draft.
  - `handover_note`: 1-line shift handover note.
  - `suggested_category`: 2–4 word category label.
  - `telemetry`: cache status (`MISS` / `EXACT HIT`), PII redaction counts, LLM + embedding tokens, actual & shadow USD cost, latency ms, LangSmith `trace_id`.

---

## 2. Sup AI Floating Assistant (`POST /api/agent/chat` & `POST /api/agent/execute`)
- **Inputs Sent to AI**:
  - `today`: current ISO date (`YYYY-MM-DD`) for natural date conversion (e.g. `"Jan 31st"` → `2027-01-31`).
  - `context` (automatically attached when viewing a Ticket, Category, or SOP; removable by user):
    - **Ticket attached**: full sanitized ticket snapshot + related Major Events, SOPs, and Similar Tickets + list of similar old tickets that have **no investigation logs or closing comments** (prompting the user to check IFS Assyst).
    - **Category attached**: category name + up to 10 recent tickets (`reference`, `status`, `summary`).
    - **SOP attached**: SOP title, domain, category, and sanitized content (capped at 2,500 chars).
    - **Global (no context)**: workspace-level mode.
  - `chat_history` + current `message`.
- **Expected JSON Plan & Responses**:
  - `intent = "answer"`: direct conversational answer.
  - `intent = "query_db"`: structured read-only filter (`entity`, `date_from`, `date_to`, `item_name`, `category`, `status`, `search_text`, `aggregate`), executed safely via SQLAlchemy and synthesized into exact counts/rows.
  - `intent = "propose_action"`: prefilled **Confirm Action** card (`create_ticket`, `update_ticket`, `add_investigation_log`, `create_event`, `update_event`) executed **only** after user clicks **Approve & Execute** (`POST /api/agent/execute`). Deletions are strictly prohibited.

---

## 3. Similar Tickets & Global Search (`GET /api/tickets/{id}/context`, `GET /api/search`)
- **Inputs**:
  - Context endpoint embeds `query_text` **once** and runs 3 `PgVectorStore.search()` calls (`major_event`, `sop`, `ticket`) with `RRF` (`k=60`) combining `pgvector` cosine distance and `BM25` (with stopword filtering).
  - Global Search runs on **Search button click / Enter** (auto-search on typing is gated behind `NEXT_PUBLIC_ENABLE_AUTO_SEARCH=true`).
- **Expected Response**: Ranked `SearchMatch[]` (`doc_type`, `source_id`, `source_ref`, `title`, `snippet`, `match_type`, `dense_score`, `bm25_score`, `rrf_score`).

---

## 4. AI Category Rename (`POST /api/sops/categories/ai-suggest-name`)
- **Inputs**: Current `cluster_label` + up to 10 ticket `[item_name] summary` lines from that category.
- **Expected Response**: `{ old_label, suggested_label }` (concise 2–4 word Title Case name).

---

## 5. AI SOP Draft (`POST /api/sops/ai-draft`)
- **Inputs**: Up to 8 recent tickets in the category (`reference`, `item_name`, `summary`, `description[:250]`, and up to 3 `investigation_logs` per ticket).
- **Expected Response**:
  - `title`: `SOP: <concise title>`
  - `content`: Clean HTML preserving unique verbatim ticket summaries under **`<h3>Symptom / Issue Pattern</h3>`** (for strong future vector/keyword matching) followed by **`<h3>Investigation & Resolution</h3>`** steps.
