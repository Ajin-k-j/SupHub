import time
import numpy as np
from sqlalchemy.orm import Session

from app.ai.cost_tracker import record_usage
from app.ai.embeddings import get_embedding_provider
from app.ai.vector_store import get_vector_store
from app.config import get_settings
from app.schemas import SearchMatch


class HybridRetriever:
    """Supports Hybrid (Dense + BM25 RRF), Semantic-only, and Keyword-only search."""

    def __init__(self, rrf_k: int | None = None, min_dense_score: float | None = None):
        settings = get_settings()
        self.rrf_k = rrf_k if rrf_k is not None else settings.RRF_K
        self.min_dense_score = min_dense_score if min_dense_score is not None else settings.MIN_DENSE_SCORE
        self.embedder = get_embedding_provider()

    def embed_query(self, db: Session, query: str, ticket_id: int | None = None) -> np.ndarray:
        """Embed a query string once and record query_embed usage."""
        t0 = time.perf_counter()
        res = self.embedder.embed_with_usage([query])
        latency_ms = int((time.perf_counter() - t0) * 1000)
        record_usage(
            db,
            operation="query_embed",
            outcome="miss",
            provider=self.embedder.provider_name,
            model_id=res.model,
            prompt_tokens=res.input_tokens,
            is_estimated=res.is_estimated,
            latency_ms=latency_ms,
            ticket_id=ticket_id,
            execution_mode="local_python" if self.embedder.provider_name in {"hashing", "fastembed"} else "cloud",
        )
        return res.vectors[0]

    def search(
        self,
        db: Session,
        query: str,
        doc_types: list[str] | None = None,
        exclude_source_id: int | None = None,
        exclude_doc_type: str | None = None,
        mode: str = "hybrid",  # hybrid | semantic | keyword
        min_dense_override: float | None = None,
        allow_low_score_fallback: bool = True,
        top_k: int = 8,
        query_vector: np.ndarray | None = None,
        ticket_id: int | None = None,
    ) -> list[SearchMatch]:
        if not query.strip():
            return []

        q_vec = query_vector
        if q_vec is None:
            if mode == "keyword":
                q_vec = np.zeros((self.embedder.dimension,), dtype=np.float32)
            else:
                q_vec = self.embed_query(db, query, ticket_id=ticket_id)

        effective_min_dense = (
            min_dense_override if min_dense_override is not None else self.min_dense_score
        )
        store = get_vector_store(db)
        return store.search(
            db=db,
            query_text=query,
            query_vector=q_vec,
            doc_types=doc_types,
            exclude_doc_type=exclude_doc_type,
            exclude_source_id=exclude_source_id,
            mode=mode,
            min_dense_score=effective_min_dense,
            rrf_k=self.rrf_k,
            allow_low_score_fallback=allow_low_score_fallback,
            top_k=top_k,
        )
