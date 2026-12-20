# SupHub — AI-Assisted Support Operations & Shift Handover

SupHub is a cloud-deployable production support operations workspace built with **FastAPI**, **Next.js 16.5.1 (App Router)**, **Supabase PostgreSQL (`pgvector`)**, **Cloudflare Workers AI (`@cf/baai/bge-small-en-v1.5`)**, **Groq (`openai/gpt-oss-120b` via LangChain `ChatGroq`)**, and **LangSmith** (`suphub-capstone`).

## Key Features
- **Shift Handover & IFS Assyst Import**: Multi-shift (`S1`/`S2`/`S3`) ticket tracking, missing-ticket detection, investigation logs, and structured handover preparation/finalization.
- **Hybrid RAG Search**: Dense (`pgvector` cosine similarity) + Sparse (`BM25` with stopword filtering) + Reciprocal Rank Fusion (`RRF`) across tickets, SOPs, and Major Events.
- **Human-in-the-Loop AI Ticket Copilot**: Grounded incident summaries, root causes with inline citations, diagnostic steps, IFS update drafts, 1-line handover notes, and follow-up Q&A—with one-click engineer approval actions.
- **Security & Guardrails**: Full-app Demo Access Key gate (`HttpOnly` signed cookie via same-origin Next.js proxy + `X-Demo-Key` header), RBAC hooks, atomic DB-backed rate limiting, daily hard caps, pre-cloud PII/secret redaction, prompt-injection blocking, and post-LLM destructive-command & citation checks.
- **Cost & Telemetry Dashboard (`/metrics`)**: Actual vs Shadow USD cost tracking for LLM + Embeddings (query vs ingestion split), two-tier exact/semantic cache hit rates, `p50`/`p95` latency, 1,000-request projections, and live pricing configuration.

## Documentation
- **[External Setup & Deployment Guide](docs/EXTERNAL_SETUP.md)** — Step-by-step instructions for Cloudflare Workers AI, Supabase Pooler (`pgvector`), Groq, LangSmith, Vercel Hobby, and troubleshooting.
- **[Architecture & Design Decisions](docs/ARCHITECTURE_AND_DECISIONS.md)** — System diagrams, Phase A token-optimization audit fixes, DB schema, API reference, and ADRs.

## Quick Local Run & Tests

### Backend (`backend/`)
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
.\.venv\Scripts\python.exe -m pytest -v
.\.venv\Scripts\uvicorn.exe app.main:app --reload --port 8000
```

### Frontend (`frontend/`)
```powershell
cd frontend
npm install
npx tsc --noEmit
npm run lint
npm run build
npm run dev
```

## Submission Placeholders (Update After Live Deployment)
- **Live Frontend URL**: `<TBD after Vercel deployment>`
- **Live Backend Health URL**: `<TBD after Vercel deployment>/health`
- **LangSmith Public Trace Link**: `<TBD after running smoke_test_cloud.py / profile_cost.py>`
- **Measured Cost Profile (`cost_profile_report.json`)**: `<TBD — run backend/scripts/profile_cost.py against deployed server and paste measured numbers here>`
- **Screenshots**: `<TBD — add screenshots of Demo Auth Gate, Ticket AI Copilot, and /metrics dashboard>`
