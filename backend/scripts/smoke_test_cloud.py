"""End-to-end cloud smoke test for Supabase + Cloudflare + Groq + LangSmith.

Run after filling real keys in backend/.env:
  cd backend
  .\\.venv\\Scripts\\python.exe scripts\\smoke_test_cloud.py
"""

import os
from pathlib import Path
import sys
from sqlalchemy import text

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.ai.copilot import run_ticket_copilot
from app.ai.cost_tracker import seed_pricing_config
from app.ai.embeddings import get_embedding_provider
from app.ai.indexer import index_ticket
from app.ai.vector_store import get_vector_store
from app.config import get_settings
from app.db.database import SessionLocal, init_db
from app.db.models import Ticket
from app.security import enforce_rate_limit


def main() -> None:
    settings = get_settings()
    if settings.LANGSMITH_TRACING and settings.LANGSMITH_API_KEY:
        os.environ["LANGSMITH_TRACING"] = "true"
        os.environ["LANGSMITH_API_KEY"] = settings.LANGSMITH_API_KEY
        os.environ["LANGSMITH_PROJECT"] = settings.LANGSMITH_PROJECT
        os.environ["LANGSMITH_ENDPOINT"] = settings.LANGSMITH_ENDPOINT

    print(f"1. Checking DB & pgvector ({settings.VECTOR_STORE_BACKEND})...")
    init_db()
    db = SessionLocal()
    try:
        seed_pricing_config(db)
        db.execute(text("SELECT 1")).scalar()
        print("   DB connection OK.")

        print("2. Checking atomic rate_limits increment...")
        enforce_rate_limit(db, scope="smoke_test", identifier="127.0.0.1", limit_rpm=100)
        print("   rate_limits OK.")

        print(f"3. Checking EmbeddingProvider ({settings.EMBEDDING_PROVIDER}, pooling={settings.EMBEDDING_POOLING})...")
        embedder = get_embedding_provider()
        emb_res = embedder.embed_with_usage(["Smoke test checkout 502 error"])
        assert emb_res.vectors.shape == (1, settings.EMBEDDING_DIM)
        print(f"   Embedding OK: shape={emb_res.vectors.shape}, tokens={emb_res.input_tokens}, estimated={emb_res.is_estimated}")

        print("4. Upserting smoke ticket & testing VectorStore search...")
        tk = db.query(Ticket).filter(Ticket.reference == "SMOKE-001").first()
        if tk is None:
            tk = Ticket(
                reference="SMOKE-001",
                item_name="Checkout Service",
                category="INCIDENT",
                status="OPEN",
                summary="Smoke test payment gateway 502",
                description="Transient 502 error during card capture.",
            )
            db.add(tk)
            db.flush()
        index_ticket(db, tk)
        db.commit()
        db.refresh(tk)

        store = get_vector_store(db)
        matches = store.search(
            db,
            query_text="payment gateway 502",
            query_vector=emb_res.vectors[0],
            doc_types=["ticket"],
            top_k=3,
        )
        print(f"   VectorStore search OK: {len(matches)} match(es).")

        print(f"5. Running Copilot ({settings.LLM_PROVIDER} / {settings.LLM_MODEL}) — MISS then EXACT HIT...")
        r1 = run_ticket_copilot(db, tk, user_id="smoke-test", request_id="smoke-1")
        r2 = run_ticket_copilot(db, tk, user_id="smoke-test", request_id="smoke-2")
        print(f"   Run 1: {r1['telemetry']['cache_status']} | trace_id={r1['telemetry']['trace_id']}")
        print(f"   Run 2: {r2['telemetry']['cache_status']} | latency={r2['telemetry']['latency_ms']}ms")
        print("\nALL CLOUD SMOKE CHECKS PASSED!")
    finally:
        db.close()


if __name__ == "__main__":
    main()
