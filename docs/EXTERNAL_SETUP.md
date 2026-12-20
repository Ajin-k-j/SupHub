# External Services & Cloud Deployment Setup Guide

This guide walks through setting up every external service and deploying **SupHub** from scratch.

> **Security Note:** Never commit `.env`, `.env.local`, `*.csv`, `*.xlsx`, or `*.db` files. Always use `.env.example` as a template.

---

## 1. Generate Security Secrets

Run Python locally to generate two strong random secrets (`DEMO_ACCESS_CODE` and `SESSION_SECRET`):

```bash
python -c "import secrets; print('DEMO_ACCESS_CODE=' + secrets.token_urlsafe(24)); print('SESSION_SECRET=' + secrets.token_urlsafe(32))"
```

---

## 2. Cloudflare Workers AI (`@cf/baai/bge-small-en-v1.5`)

1. Log in to the [Cloudflare Dashboard](https://dash.cloudflare.com/) and copy your **Account ID** (found on the right sidebar of Overview / Workers & Pages).
2. Go to **My Profile → API Tokens → Create Token → Create Custom Token**:
   - **Permissions**: `Account` → `Workers AI` → `Read` (and `Edit` if needed).
   - **Account Resources**: Include your account.
3. Copy the generated API token into `CLOUDFLARE_API_TOKEN`.
4. **Important Details**:
   - Endpoint: `POST https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/@cf/baai/bge-small-en-v1.5`
   - **Explicit Pooling**: SupHub sends `"pooling": "cls"` (Cloudflare's default `"mean"` is incompatible with `bge-small` CLS embeddings).
   - **512-Token Window**: SupHub truncates single inputs safely before sending to prevent HTTP 400 errors on oversized ticket descriptions.
   - **Free Tier**: Cloudflare Workers AI includes `10,000 Neurons/day` on the free tier; reference paid pricing is tracked as shadow cost (`$0.020 / 1M tokens`).

### Verify Cloudflare Connectivity via `curl`
```bash
curl -X POST "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/ai/run/@cf/baai/bge-small-en-v1.5" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"text":["Test checkout 502 error"],"pooling":"cls"}'
```

---

## 3. Supabase PostgreSQL + `pgvector`

1. Create a free project in [Supabase](https://supabase.com/).
2. Open **SQL Editor** and enable `pgvector`:
   ```sql
   CREATE EXTENSION IF NOT EXISTS vector;
   ```
3. **Why Direct Port `5432` Fails on Vercel/Render**:
   - Supabase's Direct connection (`db.<ref>.supabase.co:5432`) is **IPv6-only** by default, which fails with `Network is unreachable` / `Connection refused` on IPv4-only serverless platforms (Vercel Hobby, Render free).
4. **Use Shared Pooler (Supavisor)**:
   - Open **Project Settings → Database → Connection String → URI**.
   - Select **Transaction** mode (**port `6543`**) for serverless deployments (Vercel). SupHub automatically configures `NullPool` and `prepare_threshold=None` for port `6543`.
   - Select **Session** mode (**port `5432` on `*.pooler.supabase.com`**) only for persistent local debugging if needed.
   - **URL-encode special characters** in your password (e.g., `@` → `%40`, `#` → `%23`, `/` → `%2F`).
   - Format for `psycopg` v3:
     ```text
     postgresql+psycopg://postgres.<project-ref>:<url-encoded-password>@aws-0-<region>.pooler.supabase.com:6543/postgres?sslmode=require
     ```
5. **Inactivity Reminder**: Supabase Free projects pause after **7 days of inactivity**. Wake the project in the Supabase Dashboard before a live demo.

---

## 4. Groq API (`openai/gpt-oss-120b`)

1. Create an API key in the [Groq Console](https://console.groq.com/).
2. Set `GROQ_API_KEY=<your-key>`, `LLM_PROVIDER=groq`, and `LLM_MODEL=openai/gpt-oss-120b` (or `openai/gpt-oss-20b` for faster/lower-cost fallback).
3. Verify current Groq pricing in the Console and update `/metrics` → **Model Pricing Config** (`PATCH /api/metrics/pricing/{model_id}`) if you want actual costs to reflect free-tier vs paid rates.

---

## 5. LangSmith (`suphub-capstone`)

1. Create an API key in [LangSmith](https://smith.langchain.com/).
2. Set:
   - `LANGSMITH_TRACING=true`
   - `LANGSMITH_API_KEY=<your-key>`
   - `LANGSMITH_PROJECT=suphub-capstone`
   - `LANGSMITH_ENDPOINT=https://api.smith.langchain.com` (use `https://eu.api.smith.langchain.com` for EU accounts).
3. **Note**: Use a classic project name (`suphub-capstone`); avoid setting conflicting agent/deployment IDs if you only want trace logging.

---

## 6. Local Cloud Testing Workflow

1. Copy `backend/.env.example` to `backend/.env` and fill in your real Supabase, Cloudflare, Groq, LangSmith, `DEMO_ACCESS_CODE`, and `SESSION_SECRET`.
2. Copy `frontend/.env.example` to `frontend/.env.local` (leave `BACKEND_API_URL=http://127.0.0.1:8000` and `NEXT_PUBLIC_API_URL` empty).
3. Run the end-to-end cloud smoke test:
   ```powershell
   cd backend
   .\.venv\Scripts\python.exe scripts\smoke_test_cloud.py
   ```
4. Seed synthetic data (45 tickets, 6 SOPs, 3 major events):
   ```powershell
   .\.venv\Scripts\python.exe scripts\seed_synthetic.py
   ```
5. Start backend and frontend locally:
   ```powershell
   # Terminal 1 (backend)
   cd backend
   .\.venv\Scripts\uvicorn.exe app.main:app --reload --port 8000

   # Terminal 2 (frontend)
   cd frontend
   npm run dev
   ```
6. Run the 22-request cost profiler against your local server:
   ```powershell
   cd backend
   .\.venv\Scripts\python.exe scripts\profile_cost.py --api-url http://127.0.0.1:8000 --demo-key <YOUR_DEMO_ACCESS_CODE>
   ```

---

## 7. Deploying to Vercel Hobby (Backend + Frontend)

Deploy **two separate Vercel projects** from the same Git repository:

### Project A: Backend (`Root Directory = backend`)
- Framework Preset: `Other` (uses `backend/vercel.json`).
- Environment Variables:

| Variable | Value |
|---|---|
| `APP_ENV` | `production` |
| `DATABASE_URL` | `postgresql+psycopg://postgres.<ref>:<pw>@aws-0-<region>.pooler.supabase.com:6543/postgres?sslmode=require` |
| `VECTOR_STORE_BACKEND` | `pgvector` |
| `EMBEDDING_PROVIDER` | `cloudflare` |
| `EMBEDDING_MODEL` | `@cf/baai/bge-small-en-v1.5` |
| `EMBEDDING_DIM` | `384` |
| `EMBEDDING_POOLING` | `cls` |
| `EMBEDDING_BATCH_SIZE` | `64` |
| `CLOUDFLARE_ACCOUNT_ID` | `<your-account-id>` |
| `CLOUDFLARE_API_TOKEN` | `<your-token>` |
| `LLM_PROVIDER` | `groq` |
| `LLM_MODEL` | `openai/gpt-oss-120b` |
| `GROQ_API_KEY` | `<your-groq-key>` |
| `CACHE_BACKEND` | `postgres` |
| `DEMO_ACCESS_CODE` | `<your-strong-demo-key>` |
| `SESSION_SECRET` | `<your-strong-session-secret>` |
| `COOKIE_SECURE` | `true` |
| `COOKIE_SAMESITE` | `lax` (use `lax` when using frontend same-origin proxy; use `none` only for cross-origin) |
| `CORS_ORIGINS` | `https://<your-frontend>.vercel.app` |
| `LANGSMITH_TRACING` | `true` |
| `LANGSMITH_API_KEY` | `<your-langsmith-key>` |
| `LANGSMITH_PROJECT` | `suphub-capstone` |
| `LANGSMITH_ENDPOINT` | `https://api.smith.langchain.com` |

### Project B: Frontend (`Root Directory = frontend`)
- Framework Preset: `Next.js`
- Environment Variables:

| Variable | Value |
|---|---|
| `BACKEND_API_URL` | `https://<your-backend>.vercel.app` |
| *(omit `NEXT_PUBLIC_API_URL`)* | Leave unset so `next.config.ts` `rewrites()` proxies `/api/*` first-party |

### Portable Alternative: Render (`backend/render.yaml` / `backend/Dockerfile`)
Connect your repo on Render using `backend/render.yaml` (free web service) and set the same secret environment variables in the Render dashboard.

---

## 8. Troubleshooting Table

| Symptom | Cause | Fix |
|---|---|---|
| `prepared statement "..." already exists` | Supavisor port `6543` with prepared statements enabled | Ensure `DATABASE_URL` uses port `6543` so `database.py` applies `NullPool` + `prepare_threshold=None` |
| `Network is unreachable` / `Connection refused` on port `5432` | Direct Supabase host is IPv6-only | Switch to Shared Pooler host `*.pooler.supabase.com:6543` |
| `401 Invalid API Key` (Cloudflare / Groq / LangSmith) | Expired or missing token / wrong Account ID | Verify token permissions (`Workers AI: Read`) and Account ID |
| `401 Demo session expired` on Safari/Brave | Cross-site cookie blocked | Leave `NEXT_PUBLIC_API_URL` unset and set `BACKEND_API_URL` so `rewrites()` keeps cookies first-party |
| `429 Rate limit exceeded` | Per-IP RPM (`login: 5/m`, `ai: 10/m`) or daily cap hit | Wait for `Retry-After` seconds; cached AI responses still work |
| Supabase connection timeout after idle | Free tier paused after 7 days | Wake database in Supabase Dashboard |
| Poor semantic recall on `bge-small` | Pooling mismatch (`mean` vs `cls`) | Ensure `EMBEDDING_POOLING=cls` and re-index vectors |
| Cloudflare `400` on large ticket | Input exceeded 512-token model window | `CloudflareEmbeddingProvider` truncates to 1400 chars / 350 words |
