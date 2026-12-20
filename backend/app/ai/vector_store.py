from abc import ABC, abstractmethod
from datetime import datetime
import hashlib
import re
import numpy as np
from rank_bm25 import BM25Okapi
from sqlalchemy.orm import Session, load_only

from app.config import get_settings
from app.db.models import VectorChunk
from app.schemas import SearchMatch

_TOKEN_RE = re.compile(r"[a-z0-9]+(?:[-_.][a-z0-9]+)*")
_STOPWORDS = frozenset(
    {
        "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from",
        "has", "have", "he", "in", "is", "it", "its", "of", "on", "or", "she",
        "that", "the", "their", "there", "these", "they", "this", "to", "was",
        "were", "will", "with", "you", "your",
    }
)


def tokenize_bm25(text: str) -> list[str]:
    """Tokenize text for BM25 while filtering common English stopwords."""
    tokens = _TOKEN_RE.findall((text or "").lower())
    filtered = [t for t in tokens if t not in _STOPWORDS and len(t) > 1]
    return filtered or tokens


def compute_content_hash(text: str) -> str:
    """Compute SHA-256 hex digest of normalized text."""
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()


def _extract_vector(chunk: VectorChunk) -> np.ndarray | None:
    if chunk.embedding is not None:
        return np.asarray(chunk.embedding, dtype=np.float32)
    if chunk.embedding_bytes:
        return np.frombuffer(chunk.embedding_bytes, dtype=np.float32)
    return None


def _fuse_and_rank(
    valid_chunks: list[VectorChunk],
    dense_scores: dict[int, float],
    query_text: str,
    mode: str,
    effective_min_dense: float,
    rrf_k: int,
    allow_low_score_fallback: bool,
    top_k: int,
) -> list[SearchMatch]:
    """Shared Dense + BM25 + RRF fusion logic across PgVectorStore and SqliteVectorStore."""
    if not valid_chunks:
        return []

    dense_ranked = sorted(
        [c for c in valid_chunks if dense_scores.get(c.id, 0.0) >= effective_min_dense],
        key=lambda c: dense_scores[c.id],
        reverse=True,
    )
    dense_rank_map = {c.id: idx + 1 for idx, c in enumerate(dense_ranked)}

    tokenized_corpus = [tokenize_bm25(c.chunk_text) for c in valid_chunks]
    bm25 = BM25Okapi(tokenized_corpus)
    q_tokens = tokenize_bm25(query_text)
    raw_bm25 = bm25.get_scores(q_tokens) if q_tokens else np.zeros(len(valid_chunks))
    q_set = set(q_tokens)
    bm25_scores: dict[int, float] = {}
    for i, chunk in enumerate(valid_chunks):
        score_val = float(raw_bm25[i])
        if score_val <= 0.0 and len(valid_chunks) <= 2 and q_set:
            overlap = len(q_set & set(tokenized_corpus[i]))
            if overlap > 0:
                score_val = float(overlap) / len(q_set)
        bm25_scores[chunk.id] = score_val

    bm25_ranked = sorted(
        [c for c in valid_chunks if bm25_scores[c.id] > 0.0],
        key=lambda c: bm25_scores[c.id],
        reverse=True,
    )
    bm25_rank_map = {c.id: idx + 1 for idx, c in enumerate(bm25_ranked)}

    chunk_by_id = {c.id: c for c in valid_chunks}
    fused: list[tuple[int, float, str]] = []

    if mode == "semantic":
        for c in dense_ranked:
            fused.append((c.id, dense_scores[c.id], "semantic"))
    elif mode == "keyword":
        for c in bm25_ranked:
            fused.append((c.id, bm25_scores[c.id], "keyword"))
    else:
        candidate_ids = set(dense_rank_map.keys()) | set(bm25_rank_map.keys())
        for cid in candidate_ids:
            r_dense = dense_rank_map.get(cid)
            r_bm25 = bm25_rank_map.get(cid)
            score = 0.0
            if r_dense is not None:
                score += 1.0 / (rrf_k + r_dense)
            if r_bm25 is not None:
                score += 1.0 / (rrf_k + r_bm25)

            if r_dense is not None and r_bm25 is not None:
                m_type = "hybrid"
            elif r_dense is not None:
                m_type = "semantic"
            else:
                m_type = "keyword"
            fused.append((cid, score, m_type))
        fused.sort(key=lambda item: item[1], reverse=True)

    if not fused and allow_low_score_fallback and mode in {"hybrid", "semantic"}:
        top_fallback = sorted(valid_chunks, key=lambda c: dense_scores.get(c.id, 0.0), reverse=True)[:top_k]
        return [
            SearchMatch(
                chunk_id=c.id,
                doc_type=c.doc_type,
                source_id=c.source_id,
                source_ref=c.source_ref,
                title=c.title,
                domain_item=c.domain_item,
                snippet=c.chunk_text[:280],
                match_type="semantic",
                dense_score=round(dense_scores.get(c.id, 0.0), 4),
                bm25_score=round(bm25_scores.get(c.id, 0.0), 4),
                rrf_score=round(1.0 / (rrf_k + i + 1), 6),
            )
            for i, c in enumerate(top_fallback)
            if dense_scores.get(c.id, 0.0) > 0.15
        ]

    results: list[SearchMatch] = []
    seen_sources: set[tuple[str, int]] = set()
    for cid, score_val, m_type in fused:
        c = chunk_by_id[cid]
        if not allow_low_score_fallback and dense_scores.get(cid, 0.0) < effective_min_dense:
            if mode != "keyword":
                continue
        key = (c.doc_type, c.source_id)
        if key in seen_sources:
            continue
        seen_sources.add(key)
        results.append(
            SearchMatch(
                chunk_id=c.id,
                doc_type=c.doc_type,
                source_id=c.source_id,
                source_ref=c.source_ref,
                title=c.title,
                domain_item=c.domain_item,
                snippet=c.chunk_text[:300],
                match_type=m_type,
                dense_score=round(dense_scores.get(cid, 0.0), 4),
                bm25_score=round(bm25_scores.get(cid, 0.0), 4),
                rrf_score=round(score_val, 6),
            )
        )
        if len(results) >= top_k:
            break
    return results


class VectorStore(ABC):
    """Abstract interface for vector storage and hybrid search."""

    @abstractmethod
    def has_matching_hash(
        self,
        db: Session,
        doc_type: str,
        source_id: int,
        content_hash: str,
        embedding_model: str,
        embedding_pooling: str,
    ) -> bool:
        """Return True if stored chunks already match the content_hash, model, and pooling."""

    @abstractmethod
    def upsert_chunks(
        self,
        db: Session,
        doc_type: str,
        source_id: int,
        source_ref: str,
        title: str,
        domain_item: str,
        chunk_texts: list[str],
        vectors: np.ndarray,
        embedding_model: str,
        embedding_pooling: str,
        content_hash: str,
    ) -> None:
        """Replace chunks for a source document."""

    @abstractmethod
    def delete_by_source(self, db: Session, doc_type: str, source_id: int) -> None:
        """Delete all chunks belonging to a source document."""

    @abstractmethod
    def get_vectors_by_source_ids(
        self,
        db: Session,
        doc_type: str,
        source_ids: list[int],
        expected_model: str | None = None,
        expected_pooling: str | None = None,
    ) -> dict[int, np.ndarray]:
        """Return cached embedding vectors keyed by source_id."""

    @abstractmethod
    def search(
        self,
        db: Session,
        query_text: str,
        query_vector: np.ndarray,
        doc_types: list[str] | None = None,
        exclude_doc_type: str | None = None,
        exclude_source_id: int | None = None,
        mode: str = "hybrid",
        min_dense_score: float = 0.35,
        rrf_k: int = 60,
        allow_low_score_fallback: bool = True,
        top_k: int = 8,
    ) -> list[SearchMatch]:
        """Run semantic, keyword, or hybrid RRF search."""


class BaseChunkVectorStore(VectorStore):
    """Shared CRUD helpers for VectorChunk-backed stores."""

    def has_matching_hash(
        self,
        db: Session,
        doc_type: str,
        source_id: int,
        content_hash: str,
        embedding_model: str,
        embedding_pooling: str,
    ) -> bool:
        if not content_hash:
            return False
        existing = (
            db.query(VectorChunk.id)
            .filter(
                VectorChunk.doc_type == doc_type,
                VectorChunk.source_id == source_id,
                VectorChunk.content_hash == content_hash,
                VectorChunk.embedding_model == embedding_model,
                VectorChunk.embedding_pooling == embedding_pooling,
            )
            .first()
        )
        return existing is not None

    def delete_by_source(self, db: Session, doc_type: str, source_id: int) -> None:
        db.query(VectorChunk).filter(
            VectorChunk.doc_type == doc_type,
            VectorChunk.source_id == source_id,
        ).delete(synchronize_session=False)

    def upsert_chunks(
        self,
        db: Session,
        doc_type: str,
        source_id: int,
        source_ref: str,
        title: str,
        domain_item: str,
        chunk_texts: list[str],
        vectors: np.ndarray,
        embedding_model: str,
        embedding_pooling: str,
        content_hash: str,
    ) -> None:
        self.delete_by_source(db, doc_type, source_id)
        db.flush()
        now = datetime.utcnow()
        for idx, (chunk_str, vec) in enumerate(zip(chunk_texts, vectors)):
            vec_f32 = np.asarray(vec, dtype=np.float32)
            db.add(
                VectorChunk(
                    chunk_key=f"{doc_type}:{source_id}:{idx}",
                    doc_type=doc_type,
                    source_id=source_id,
                    source_ref=source_ref,
                    title=title[:300],
                    domain_item=domain_item[:160],
                    chunk_text=chunk_str,
                    embedding=vec_f32.tolist(),
                    embedding_bytes=vec_f32.tobytes(),
                    embedding_dim=int(len(vec_f32)),
                    embedding_model=embedding_model,
                    embedding_pooling=embedding_pooling,
                    content_hash=content_hash,
                    updated_at=now,
                )
            )

    def get_vectors_by_source_ids(
        self,
        db: Session,
        doc_type: str,
        source_ids: list[int],
        expected_model: str | None = None,
        expected_pooling: str | None = None,
    ) -> dict[int, np.ndarray]:
        if not source_ids:
            return {}
        q = db.query(VectorChunk).filter(
            VectorChunk.doc_type == doc_type,
            VectorChunk.source_id.in_(source_ids),
        )
        if expected_model:
            q = q.filter(VectorChunk.embedding_model == expected_model)
        if expected_pooling:
            q = q.filter(VectorChunk.embedding_pooling == expected_pooling)
        rows = q.all()
        out: dict[int, np.ndarray] = {}
        for row in rows:
            if row.source_id in out:
                continue
            vec = _extract_vector(row)
            if vec is not None:
                out[row.source_id] = vec
        return out


class SqliteVectorStore(BaseChunkVectorStore):
    """In-process NumPy + BM25 vector store for SQLite local & offline test runs."""

    def search(
        self,
        db: Session,
        query_text: str,
        query_vector: np.ndarray,
        doc_types: list[str] | None = None,
        exclude_doc_type: str | None = None,
        exclude_source_id: int | None = None,
        mode: str = "hybrid",
        min_dense_score: float = 0.35,
        rrf_k: int = 60,
        allow_low_score_fallback: bool = True,
        top_k: int = 8,
    ) -> list[SearchMatch]:
        if not query_text.strip():
            return []

        q = db.query(VectorChunk)
        if doc_types:
            q = q.filter(VectorChunk.doc_type.in_(doc_types))
        chunks: list[VectorChunk] = q.all()

        if exclude_source_id is not None and exclude_doc_type is not None:
            chunks = [
                c for c in chunks if not (c.doc_type == exclude_doc_type and c.source_id == exclude_source_id)
            ]

        dense_scores: dict[int, float] = {}
        valid_chunks: list[VectorChunk] = []
        q_dim = int(len(query_vector))
        for chunk in chunks:
            if chunk.embedding_dim != q_dim:
                continue
            vec = _extract_vector(chunk)
            if vec is None or len(vec) != q_dim:
                continue
            dense_scores[chunk.id] = float(np.dot(query_vector, vec))
            valid_chunks.append(chunk)

        return _fuse_and_rank(
            valid_chunks=valid_chunks,
            dense_scores=dense_scores,
            query_text=query_text,
            mode=mode,
            effective_min_dense=min_dense_score,
            rrf_k=rrf_k,
            allow_low_score_fallback=allow_low_score_fallback,
            top_k=top_k,
        )


class PgVectorStore(BaseChunkVectorStore):
    """PostgreSQL + pgvector cosine-distance store with Hybrid BM25 + RRF."""

    def search(
        self,
        db: Session,
        query_text: str,
        query_vector: np.ndarray,
        doc_types: list[str] | None = None,
        exclude_doc_type: str | None = None,
        exclude_source_id: int | None = None,
        mode: str = "hybrid",
        min_dense_score: float = 0.35,
        rrf_k: int = 60,
        allow_low_score_fallback: bool = True,
        top_k: int = 8,
    ) -> list[SearchMatch]:
        if not query_text.strip():
            return []

        q_list = np.asarray(query_vector, dtype=np.float32).tolist()
        dist_expr = VectorChunk.embedding.cosine_distance(q_list)

        q = (
            db.query(VectorChunk, (1.0 - dist_expr).label("dense_score"))
            .options(
                load_only(
                    VectorChunk.id,
                    VectorChunk.doc_type,
                    VectorChunk.source_id,
                    VectorChunk.source_ref,
                    VectorChunk.title,
                    VectorChunk.domain_item,
                    VectorChunk.chunk_text,
                )
            )
            .filter(
                VectorChunk.embedding.is_not(None),
                VectorChunk.embedding_dim == len(query_vector),
            )
        )
        if doc_types:
            q = q.filter(VectorChunk.doc_type.in_(doc_types))
        if exclude_source_id is not None and exclude_doc_type is not None:
            q = q.filter(~((VectorChunk.doc_type == exclude_doc_type) & (VectorChunk.source_id == exclude_source_id)))

        candidate_limit = max(top_k * 3, 20) if mode == "semantic" else max(top_k * 6, 60)
        rows = q.order_by(dist_expr.asc()).limit(candidate_limit).all()

        valid_chunks: list[VectorChunk] = []
        dense_scores: dict[int, float] = {}
        for chunk, score in rows:
            valid_chunks.append(chunk)
            dense_scores[chunk.id] = float(score or 0.0)

        return _fuse_and_rank(
            valid_chunks=valid_chunks,
            dense_scores=dense_scores,
            query_text=query_text,
            mode=mode,
            effective_min_dense=min_dense_score,
            rrf_k=rrf_k,
            allow_low_score_fallback=allow_low_score_fallback,
            top_k=top_k,
        )


def get_vector_store(db: Session | None = None) -> VectorStore:
    """Return PgVectorStore on PostgreSQL/pgvector, else SqliteVectorStore."""
    settings = get_settings()
    if db is not None and db.bind is not None:
        if db.bind.dialect.name == "postgresql":
            return PgVectorStore()
        return SqliteVectorStore()
    if settings.VECTOR_STORE_BACKEND.lower() == "pgvector" and settings.is_postgres:
        return PgVectorStore()
    return SqliteVectorStore()
