# SupHub — Architecture, Audit Fixes & Design Decisions

## 1. Use Cases
SupHub is an AI-assisted **Production Support Operations, Shift Handover & Knowledge Studio** platform:
1. **Shift Operations & Handover**: Import IFS Assyst ticket exports (`.csv`/`.xlsx`), detect missing tickets across shifts, log investigations, and finalize structured shift handovers (`S1`/`S2`/`S3`).
2. **Hybrid Context & Global Search**: Surface related Major Events, Known Issues, SOPs, and historical tickets using Dense (`pgvector` / `bge-small-en-v1.5`) + Sparse (`BM25`) Reciprocal Rank Fusion (`RRF`).
3. **Human-in-the-Loop AI Ticket Copilot**: Generate grounded incident summaries, root-cause hypotheses with inline citations, diagnostic steps, IFS update drafts, 1-line handover notes, and follow-up Q&A—never mutating tickets without engineer click-approval.
4. **Cost, Cache & Guardrail Observability**: Track LLM + embedding tokens (query vs ingestion), actual vs shadow USD costs, two-tier exact/semantic cache hit rates, PII redaction, and prompt-injection blocks.

---

## 2. System Architecture

```mermaid
flowchart LR
    U[Support Engineer Browser] -->|First-Party Proxy /api/*| FE[Next.js 16.5.1 App Router]
    FE -->|HttpOnly Cookie / X-Demo-Key| API[FastAPI Backend]
    API --> SEC[Security & Atomic Rate Limiter]
    SEC --> GR[Deterministic Guardrails]
    GR --> CACHE[(Two-Tier Cache: Exact + Semantic)]
    CACHE -->|Miss| RET[HybridRetriever: Dense + BM25 RRF]
    RET --> PG[(Supabase Postgres + pgvector)]
    RET --> CF[Cloudflare Workers AI: bge-small-en-v1.5 cls]
    CACHE -->|Miss| LLM[LangChain ChatGroq: openai/gpt-oss-120b]
    API --> COST[Cost & Usage Telemetry]
    API --> LS[LangSmith Tracing: suphub-capstone]
```

---

## 3. Request & Ingestion Flows

```mermaid
sequenceDiagram
    participant E as Engineer
    participant API as FastAPI + Guardrails
    participant Cache as ai_response_cache
    participant Store as PgVectorStore / CF
    participant Groq as ChatGroq (120b)

    E->>API: POST /api/tickets/{id}/ai-assist/chat
    API->>API: Auth + Rate Limit + Injection/Bounds Check + PII Redact
    API->>Cache: Check Exact SHA-256 Key
    alt Exact Hit
        Cache-->>E: Return Cached Response ($0, 0 LLM tokens)
    else Semantic Check (Single-turn)
        API->>Store: Embed query once (Cloudflare cls)
        API->>Cache: Cosine similarity >= 0.90?
        alt Semantic Hit
            Cache-->>E: Return Cached Response ($0 LLM)
        else Miss / Multi-turn
            API->>API: Check DAILY_LLM_CALL_CAP
            API->>Store: Single-pass Hybrid Search (Events, SOPs, Tickets)
            API->>Groq: Static-prefix LCEL prompt (temperature=0)
            Groq-->>API: Grounded Response + Token Usage
            API->>API: Output PII Re-redact + Destructive Cmd + Citation Check
            API->>Cache: Store Response + Record UsageLog
            API-->>E: Response + Telemetry Strip
        end
    end
```

---

## 4. Phase A Audit Findings & Token-Optimization Fixes

| Issue Discovered | Before | After (Implemented) |
|---|---|---|
| 3x redundant query embedding in `GET /api/tickets/{id}/context` | Embedded `query_text` 3 separate times (`major_event`, `sop`, `ticket`) | Embedded **once** via `HybridRetriever.embed_query()` and shared `query_vector` |
| Base64 image bloat from `RichTextEditor` | Inline `data:image/...;base64,...` passed into hashing, embeddings, and prompts | `strip_html()` strips `<script>`, `<style>`, `<img>`, and `data:image/...;base64,...` before hashing/AI; `RichTextEditor` warns on >200 KB pastes |
| Missing `content_hash` deduplication | Re-embedded unchanged tickets/SOPs/events on every edit or re-import | SHA-256 `content_hash` + `embedding_model` + `embedding_pooling` check skips unchanged items |
| Row-by-row embedding during CSV/XLSX import | Synchronous `index_ticket()` per row | `index_tickets_batch()` deduplicates and embeds in batches of 64 |
| Re-embedding on category clustering slider changes | Re-embedded all closed tickets on every `/api/sops/cluster` call | Reuses stored vectors from `vector_chunks` via `get_vectors_by_source_ids()` |
| BM25 filler word noise | Unfiltered tokens in BM25 | Added English stopword filtering in `tokenize_bm25()` |
| Cloud bundle bloat (`fastembed` / `onnxruntime` / `scikit-learn`) | Eager `fastembed` import + `scikit-learn` (>500 MB) | Moved `fastembed`/`onnxruntime` to `requirements-local.txt`; replaced `scikit-learn` clustering/TF-IDF with pure NumPy (~151 MB total) |
| SQLite-only `PRAGMA` in `init_db()` | Failed on PostgreSQL | Dialect-safe `init_db()` with `CREATE EXTENSION IF NOT EXISTS vector` + `ADD COLUMN IF NOT EXISTS` |
| `dangerouslySetInnerHTML` XSS risk | Unsanitized HTML rendering in `RichContent` | Sanitized via `DOMPurify.sanitize()` |

---

## 5. Database Schema & API Overview

### Core & New Tables
- **Existing**: `shift_sessions`, `handover_entries`, `tickets`, `ticket_import_history`, `investigation_logs`, `major_events`, `shift_tasks`, `ticket_categories`, `sop_docs`, `vector_chunks` (extended with `embedding vector(384)`, `embedding_model`, `embedding_pooling`, `content_hash`, `updated_at`, and `created_by_user_id` attribution hooks).
- **New**:
  - `rate_limits`: `(bucket_key, window_start, count, updated_at)` for atomic per-IP RPM limits and daily global caps.
  - `ai_response_cache`: `(exact_key, ticket_id, prompt_version, question_text, question_embedding, response_json, sources_json, hit_count, expires_at)`.
  - `model_pricing_config`: dynamic free-tier vs paid rates for LLM and embedding models.
  - `usage_logs`: persistent telemetry (survives `DELETE /api/tickets/all` and `DELETE /api/metrics/cache`).

### Key API Endpoints
- `GET /health` (public)
- `POST /api/auth/demo-login`, `POST /api/auth/demo-logout`, `GET /api/auth/me`
- `POST /api/tickets/{id}/ai-assist`, `POST /api/tickets/{id}/ai-assist/chat`, `GET /api/tickets/{id}/context`
- `GET /api/metrics/cost`, `DELETE /api/metrics/cost`, `GET /api/metrics/pricing`, `PATCH /api/metrics/pricing/{model_id}`, `GET /api/metrics/cache`, `DELETE /api/metrics/cache`, `GET /api/metrics/guardrails`

---

## 6. Architecture Decision Records (ADRs)

1. **Cloudflare `bge-small-en-v1.5` (`cls`) vs Voyage/OpenAI/Gemini**: Free `10,000 Neurons/day` tier, 384-dim vectors matching `pgvector(384)`, and clean `EmbeddingProvider` ABC for zero-rewrite swaps to `OpenAIEmbeddingProvider` later. Trade-off: Cloudflare omits token usage in some responses, handled via `is_estimated=True`.
2. **Supabase Postgres + `pgvector` vs SQLite/Qdrant/Neon**: Single transactional + vector store on free tier; `NullPool` + `prepare_threshold=None` on Supavisor port `6543` avoids IPv6 and prepared-statement errors in serverless environments.
3. **Groq `openai/gpt-oss-120b` + Static-Prefix LCEL**: Fast inference with `ChatGroq` + `ChatPromptTemplate | llm`; static system instructions placed first to maximize KV prefix caching.
4. **Human-in-the-Loop Copilot vs Autonomous Agents**: Engineers explicitly click **Insert to Log**, **Add to Handover Draft**, or **Apply Category**, preventing unverified AI writes to production tickets.
5. **Two-Tier Cache & Auto-Invalidation**: Exact SHA-256 key includes `(ticket_id, ticket_content_hash, context_hash, prompt_version)` so any ticket edit or new log invalidates stale cached answers automatically; semantic cache (`>= 0.90`) accelerates single-turn Q&A while multi-turn bypasses cache.
6. **Deterministic Guardrails vs Presidio/LLM Judges**: Zero-latency regex + Luhn checks redact secrets/PII before any cloud call and flag destructive commands / unverified citations post-LLM without extra LLM cost.
7. **Full-App Demo Key Cookie + Header Auth & RBAC Hooks vs Full Auth Now**: Protects the entire demo immediately with `HttpOnly` signed cookies (first-party via Next.js `rewrites()`) + `X-Demo-Key` for scripts, while `get_current_user` + `require_roles` + `created_by_user_id` allow drop-in Supabase Auth JWT verification later.
8. **Postgres Atomic Fixed-Window Rate Limiter + Daily Caps vs In-Memory/Redis**: `INSERT ... ON CONFLICT DO UPDATE RETURNING count` works across serverless instances with zero extra infrastructure.
9. **Actual vs Shadow Cost Tracking**: Free-tier runs report `$0` actual spend alongside realistic production `shadow_cost_usd` and 1,000-request projections.
10. **Synchronous Batched Import vs Background Queue**: Batching up to 64 tickets per Cloudflare call keeps CSV imports fast within serverless timeouts.
11. **Phase 2 Rollout Roadmap**:
    - Swap `get_current_user` to Supabase Auth JWKS verification + full RBAC admin panel.
    - Offload pasted screenshots in `RichTextEditor` to Supabase Storage instead of inline base64.
    - Add Upstash Redis for sub-millisecond rate limiting / hot cache.
    - Optional browser-side `Xenova/bge-small-en-v1.5` local vector sync & async import worker queue for 10,000+ row dumps.
