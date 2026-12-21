# SupHub — Phase 1 Standing Architecture & AI Rules

You are upgrading this clean copy of **SupHub** (FastAPI + Next.js 16.5.1 App Router) into a cloud-deployed capstone POC for L1/L1.5/L2 Production Support Engineers.

## 1. Phase 1 Stack (Cloud-First, Low Lock-In)
- **Backend:** Python 3.11+ (dev: 3.13.5), FastAPI (`lifespan`), Pydantic v2, SQLAlchemy 2.x.
- **DB, Vectors, Cache & Rate Limits:** Supabase PostgreSQL + `pgvector` (`vector(384)`). Use Shared Pooler **port `6543`** (transaction mode, `NullPool`, `prepare_threshold=None`, `sslmode=require`) for IPv4 serverless hosts; keep SQLite fallback strictly for offline `pytest`/local dev.
- **Embeddings:** Cloudflare Workers AI `@cf/baai/bge-small-en-v1.5` via REST API with **explicit `"pooling": "cls"`** and L2 normalization behind an `EmbeddingProvider` ABC. Keep `fastembed`/`onnxruntime` strictly in `backend/requirements-local.txt` (never in cloud `backend/requirements.txt`).
- **LLM:** Groq via LangChain (`ChatGroq`, `temperature=0`) — primary `openai/gpt-oss-120b`, optional `openai/gpt-oss-20b`.
- **Observability:** LangSmith classic tracing project `suphub-capstone` (`@traceable`, graceful no-op when disabled).
- **Frontend:** Next.js 16.5.1 (App Router) + Tailwind CSS 4 + Lucide Icons + `DOMPurify` for all rendered HTML.
- **Hosting:** Vercel Hobby (with portable Render/`Dockerfile` configs). Do **not** assume Hugging Face Spaces Docker free tier.

## 2. Repo Layout (Extend Existing Modules — Do Not Duplicate)
Keep existing routers (`routes_shifts.py`, `routes_tickets.py`, `routes_events.py`, `routes_sops.py`, `routes_search.py`). Add only focused modules:
- `backend/app/config.py`, `backend/app/security.py`, `backend/app/db/{database.py,models.py}`
- `backend/app/ai/{embeddings.py,vector_store.py,indexer.py,retriever.py,llm_client.py,guardrails.py,copilot.py,cost_tracker.py}`
- `backend/app/api/{routes_auth.py,routes_metrics.py}` + existing routers
- `backend/scripts/{seed_synthetic.py,profile_cost.py}`, `backend/tests/`
- `docs/{EXTERNAL_SETUP.md,ARCHITECTURE_AND_DECISIONS.md}`

## 3. Non-Negotiable Invariants
- **Auth & RBAC Hooks (Phase 1 = Demo Gate):** Protect the entire app/API (except `GET /health` and `/api/auth/demo-*`) with a single `DEMO_ACCESS_CODE` via HMAC-signed `HttpOnly` cookie or `X-Demo-Key` header (`hmac.compare_digest`). Route every endpoint through `get_current_user()` + `require_roles(...)` and store `created_by_user_id` for Phase 2 Supabase Auth + RBAC.
- **Serverless-Safe Rate Limits:** Atomic fixed-window limits + global daily caps (`DAILY_LLM_CALL_CAP`, `DAILY_EMBED_TOKEN_CAP`) stored in Postgres `rate_limits` (never in-memory dicts). Return HTTP `429` + `Retry-After`. Check cache **before** incrementing daily LLM caps.
- **Token & Embedding Efficiency:** Strip inline base64 images/HTML bloat before hashing/embedding/prompting. Use `content_hash` deduplication, batched embedding calls on import, single-pass `query_vector` embedding in `/context`, and reuse stored vectors inside `cluster_tickets_by_domain()`.
- **Hybrid Search:** Dense cosine similarity + BM25 (stopwords filtered) fused via RRF (`rrf_k=60`). Preserve calibrated thresholds (`TICKET_CONTEXT_MIN_SCORE=0.70`, `SOP_EVENT_CONTEXT_MIN_SCORE=0.75`) and full source/chunk metadata.
- **Caching:** Exact SHA-256 cache on Copilot keyed by `(ticket_id, ticket_content_hash, retrieved_context_hash, prompt_version)`. Semantic cache (`>= 0.90`) applies only to standalone `/ai-assist/chat` (`chat_history == []`); multi-turn calls bypass cache. Static prompt instructions always come first to leverage Groq KV prefix caching.
- **Guardrails:** Redact PII/secrets and strip control chars **before** Cloudflare, Groq, Cache, and LangSmith calls. Block prompt injections (`400`). Post-LLM: re-redact outputs, warn on destructive commands, and verify citations against retrieved sources.
- **Cost Profiling (LLM + Embedding):** DB-seeded `model_pricing_config` (`120b`: `$0.33` / `$0.17` cached / `$0.71`; `20b`: `$0.17` / `$0.09` cached / `$0.36`; Cloudflare `bge-small`: actual `$0.0` / ref `$0.020` per 1M). Always log both `actual_cost_usd` and `shadow_cost_usd` into `usage_logs` (preserved when tickets are deleted).
- **Safety & Git Hygiene:** Never read, print, commit, or reference `.env`, `*.csv`, `*.xlsx`, `*.db`, or real client data. Never invent benchmark numbers or trace IDs in docs/README. Never hardcode `DEMO_ACCESS_CODE` in frontend code or `NEXT_PUBLIC_*`. Commit atomically using Conventional Commits.

## 4. Phase 2 Roadmap (Out of Scope Now — Keep Hooks Only)
Supabase Auth + RBAC UI, Admin dashboard, browser-side `Xenova/bge-small-en-v1.5` local vector sync, Supabase Storage for pasted images, Upstash Redis, and async CSV import queues.
