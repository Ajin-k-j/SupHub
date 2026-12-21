from collections import defaultdict
import html
import math
import re
import time
import numpy as np
from sqlalchemy.orm import Session, load_only

from app.ai.cost_tracker import record_usage
from app.ai.embeddings import get_embedding_provider
from app.ai.vector_store import compute_content_hash, get_vector_store, tokenize_bm25
from app.config import get_settings
from app.db.models import MajorEvent, SOPDoc, Ticket, TicketCategory

_SCRIPT_STYLE_RE = re.compile(r"<(script|style)[^>]*>.*?</\1>", re.IGNORECASE | re.DOTALL)
_DATA_URI_RE = re.compile(r"data:image/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+", re.IGNORECASE)
_IMG_TAG_RE = re.compile(r"<img[^>]*>", re.IGNORECASE)
_TAG_RE = re.compile(r"<[^>]+>")


def strip_html(raw: str) -> str:
    """Strip HTML tags, scripts, inline base64 image URIs, and collapse whitespace."""
    if not raw:
        return ""
    cleaned = _SCRIPT_STYLE_RE.sub(" ", raw)
    cleaned = _IMG_TAG_RE.sub(" [image] ", cleaned)
    cleaned = _DATA_URI_RE.sub(" [image] ", cleaned)
    text = _TAG_RE.sub(" ", cleaned)
    return " ".join(html.unescape(text).split())


def is_service_or_task(reference: str) -> bool:
    """Tickets starting with T or S are Service Requests / Tasks."""
    ref = (reference or "").strip().upper()
    return ref.startswith("T") or ref.startswith("S")


def _chunk_text(text: str, max_chars: int = 800, overlap: int = 120) -> list[str]:
    clean = " ".join(text.split())
    if not clean:
        return []
    if len(clean) <= max_chars:
        return [clean]
    chunks: list[str] = []
    start = 0
    while start < len(clean):
        end = start + max_chars
        chunks.append(clean[start:end])
        if end >= len(clean):
            break
        start = max(0, end - overlap)
    return chunks


def _build_ticket_text(ticket: Ticket) -> str:
    log_lines = [f"[{log.log_type}] {strip_html(log.content)}" for log in ticket.logs]
    clean_desc = strip_html(ticket.description)

    if is_service_or_task(ticket.reference):
        body = (
            "Investigation Logs:\n" + "\n".join(log_lines)
            if log_lines
            else f"Summary: {ticket.summary}"
        )
        return (
            f"Reference: {ticket.reference}\n"
            f"Item: {ticket.item_name}\n"
            f"Summary: {ticket.summary}\n{body}"
        ).strip()

    return (
        f"Reference: {ticket.reference}\n"
        f"Item: {ticket.item_name}\n"
        f"Category: {ticket.category}\n"
        f"Summary: {ticket.summary}\n"
        f"Description: {clean_desc[:3000]}\n"
        + ("\nInvestigation Logs:\n" + "\n".join(log_lines) if log_lines else "")
    ).strip()


def _upsert_chunks_if_changed(
    db: Session,
    doc_type: str,
    source_id: int,
    source_ref: str,
    title: str,
    domain_item: str,
    texts: list[str],
    operation: str,
) -> bool:
    """Embed and upsert chunks only when content_hash, model, or pooling changed."""
    non_empty = [t for t in texts if t.strip()]
    if not non_empty:
        return False

    embedder = get_embedding_provider()
    store = get_vector_store(db)
    content_hash = compute_content_hash("\n---\n".join(non_empty))

    if store.has_matching_hash(
        db,
        doc_type=doc_type,
        source_id=source_id,
        content_hash=content_hash,
        embedding_model=embedder.model_name,
        embedding_pooling=embedder.pooling,
    ):
        return False

    t0 = time.perf_counter()
    res = embedder.embed_with_usage(non_empty)
    latency_ms = int((time.perf_counter() - t0) * 1000)

    store.upsert_chunks(
        db=db,
        doc_type=doc_type,
        source_id=source_id,
        source_ref=source_ref,
        title=title,
        domain_item=domain_item,
        chunk_texts=non_empty,
        vectors=res.vectors,
        embedding_model=res.model,
        embedding_pooling=res.pooling,
        content_hash=content_hash,
    )
    record_usage(
        db,
        operation=operation,
        outcome="miss",
        provider=embedder.provider_name,
        model_id=res.model,
        prompt_tokens=res.input_tokens,
        is_estimated=res.is_estimated,
        latency_ms=latency_ms,
        ticket_id=source_id if doc_type == "ticket" else None,
        execution_mode="local_python" if embedder.provider_name in {"hashing", "fastembed"} else "cloud",
    )
    return True


def index_ticket(db: Session, ticket: Ticket) -> bool:
    """Index 1 ticket = 1 chunk, skipping if content_hash is unchanged."""
    full_text = _build_ticket_text(ticket)
    return _upsert_chunks_if_changed(
        db=db,
        doc_type="ticket",
        source_id=ticket.id,
        source_ref=ticket.reference,
        title=ticket.summary or f"Ticket {ticket.reference}",
        domain_item=ticket.item_name,
        texts=[full_text],
        operation="ingest_ticket",
    )


def index_tickets_batch(db: Session, tickets: list[Ticket]) -> int:
    """Batch-embed new or changed tickets in a single provider call sequence (max 64/batch)."""
    if not tickets:
        return 0

    from app.db.models import VectorChunk

    embedder = get_embedding_provider()
    store = get_vector_store(db)
    t_ids = [t.id for t in tickets]

    # Single batch query for existing content hashes (eliminates N+1 SELECTs)
    existing_hashes = {
        row[0]: (row[1], row[2], row[3])
        for row in db.query(
            VectorChunk.source_id,
            VectorChunk.content_hash,
            VectorChunk.embedding_model,
            VectorChunk.embedding_pooling,
        )
        .filter(VectorChunk.doc_type == "ticket", VectorChunk.source_id.in_(t_ids))
        .all()
    }

    pending: list[tuple[Ticket, str, str]] = []
    for ticket in tickets:
        full_text = _build_ticket_text(ticket)
        if not full_text:
            continue
        c_hash = compute_content_hash(full_text)
        prev = existing_hashes.get(ticket.id)
        if prev and prev == (c_hash, embedder.model_name, embedder.pooling):
            continue
        pending.append((ticket, full_text, c_hash))

    if not pending:
        return 0

    t0 = time.perf_counter()
    res = embedder.embed_with_usage([item[1] for item in pending])
    latency_ms = int((time.perf_counter() - t0) * 1000)

    for (ticket, full_text, c_hash), vec in zip(pending, res.vectors):
        store.upsert_chunks(
            db=db,
            doc_type="ticket",
            source_id=ticket.id,
            source_ref=ticket.reference,
            title=ticket.summary or f"Ticket {ticket.reference}",
            domain_item=ticket.item_name,
            chunk_texts=[full_text],
            vectors=vec.reshape(1, -1),
            embedding_model=res.model,
            embedding_pooling=res.pooling,
            content_hash=c_hash,
        )

    record_usage(
        db,
        operation="ingest_ticket",
        outcome="miss",
        provider=embedder.provider_name,
        model_id=res.model,
        prompt_tokens=res.input_tokens,
        is_estimated=res.is_estimated,
        latency_ms=latency_ms,
        execution_mode="local_python" if embedder.provider_name in {"hashing", "fastembed"} else "cloud",
    )
    return len(pending)


def index_major_event(db: Session, event: MajorEvent) -> bool:
    """Chunk and vector-embed a Major Event / Update / Known Issue and its linked tasks."""
    task_lines = [
        f"- Task ({t.shift_scope}, {t.due_date}): {t.title} — {strip_html(t.description)}"
        for t in event.tasks
    ]
    full_text = (
        f"{event.event_type}: {event.title}\n"
        f"Affected Item: {event.affected_item}\n"
        f"Severity: {event.severity} | Status: {event.status} | Date: {event.event_date}\n"
        f"Description: {strip_html(event.description)}\n"
        + ("\nLinked Tasks:\n" + "\n".join(task_lines) if task_lines else "")
    )
    chunks = _chunk_text(full_text)
    return _upsert_chunks_if_changed(
        db=db,
        doc_type="major_event",
        source_id=event.id,
        source_ref=f"EVT-{event.id}",
        title=f"[{event.event_type}] {event.title}",
        domain_item=event.affected_item,
        texts=chunks,
        operation="ingest_event",
    )


def index_sop(db: Session, sop: SOPDoc) -> bool:
    """Chunk and vector-embed an SOP document."""
    full_text = (
        f"SOP: {sop.title}\n"
        f"Domain: {sop.domain_item} | Category: {sop.category}\n"
        f"{strip_html(sop.content)}"
    )
    chunks = _chunk_text(full_text)
    return _upsert_chunks_if_changed(
        db=db,
        doc_type="sop",
        source_id=sop.id,
        source_ref=f"SOP-{sop.id}",
        title=sop.title,
        domain_item=sop.domain_item,
        texts=chunks,
        operation="ingest_sop",
    )


def _compute_tfidf_matrix(texts: list[str]) -> tuple[np.ndarray, list[str]]:
    """Lightweight pure-NumPy TF-IDF matrix (L2-normalized rows) replacing scikit-learn."""
    docs = [tokenize_bm25(t) for t in texts]
    n_docs = len(docs)
    if n_docs == 0:
        return np.zeros((0, 0), dtype=np.float32), []

    df: dict[str, int] = defaultdict(int)
    for tokens in docs:
        for tok in set(tokens):
            df[tok] += 1

    vocab = sorted(df.keys())
    if not vocab:
        return np.zeros((n_docs, 0), dtype=np.float32), []

    vocab_idx = {w: i for i, w in enumerate(vocab)}
    mat = np.zeros((n_docs, len(vocab)), dtype=np.float32)

    for row_i, tokens in enumerate(docs):
        if not tokens:
            continue
        tf: dict[str, int] = defaultdict(int)
        for tok in tokens:
            tf[tok] += 1
        for tok, count in tf.items():
            col_i = vocab_idx[tok]
            idf = math.log((1.0 + n_docs) / (1.0 + df[tok])) + 1.0
            mat[row_i, col_i] = float(count) * idf

    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    norms = np.where(norms == 0.0, 1.0, norms)
    return (mat / norms).astype(np.float32), vocab


def _top_tfidf_keywords(texts: list[str], top_n: int = 3) -> list[str]:
    mat, vocab = _compute_tfidf_matrix(texts)
    if mat.size == 0 or not vocab:
        return ["general"]
    scores = mat.sum(axis=0)
    top_indices = np.argsort(-scores)[:top_n]
    return [vocab[i] for i in top_indices if scores[i] > 0] or ["general"]


def _average_linkage_clustering(sim_matrix: np.ndarray, threshold: float) -> list[int]:
    """Pure-NumPy average-linkage agglomerative clustering (replaces scikit-learn)."""
    n = sim_matrix.shape[0]
    if n == 0:
        return []
    if n == 1:
        return [0]

    clusters: dict[int, list[int]] = {i: [i] for i in range(n)}
    while len(clusters) > 1:
        cids = list(clusters.keys())
        best_pair: tuple[int, int] | None = None
        best_sim = -1.0
        for i in range(len(cids)):
            c_a = cids[i]
            members_a = clusters[c_a]
            for j in range(i + 1, len(cids)):
                c_b = cids[j]
                members_b = clusters[c_b]
                avg_sim = float(np.mean(sim_matrix[np.ix_(members_a, members_b)]))
                if avg_sim > best_sim:
                    best_sim = avg_sim
                    best_pair = (c_a, c_b)
        if best_pair is None or best_sim < threshold:
            break
        keep, merge = best_pair
        clusters[keep].extend(clusters.pop(merge))

    labels = [0] * n
    for label_id, members in enumerate(clusters.values()):
        for idx in members:
            labels[idx] = label_id
    return labels


def _get_or_embed_ticket_vectors(db: Session, tickets: list[Ticket]) -> np.ndarray:
    """Reuse stored vectors from vector_chunks; only embed missing/stale tickets in batch."""
    if not tickets:
        return np.zeros((0, get_settings().EMBEDDING_DIM), dtype=np.float32)

    embedder = get_embedding_provider()
    store = get_vector_store(db)
    cached = store.get_vectors_by_source_ids(
        db,
        doc_type="ticket",
        source_ids=[t.id for t in tickets],
        expected_model=embedder.model_name,
        expected_pooling=embedder.pooling,
    )

    missing_indices: list[int] = []
    missing_tickets: list[Ticket] = []
    for idx, t in enumerate(tickets):
        if t.id not in cached:
            missing_indices.append(idx)
            missing_tickets.append(t)

    if missing_tickets:
        texts = [f"{t.summary}. {strip_html(t.description)[:400]}" for t in missing_tickets]
        t0 = time.perf_counter()
        res = embedder.embed_with_usage(texts)
        latency_ms = int((time.perf_counter() - t0) * 1000)
        for m_ticket, vec in zip(missing_tickets, res.vectors):
            cached[m_ticket.id] = vec
        record_usage(
            db,
            operation="reindex",
            outcome="miss",
            provider=embedder.provider_name,
            model_id=res.model,
            prompt_tokens=res.input_tokens,
            is_estimated=res.is_estimated,
            latency_ms=latency_ms,
            execution_mode="local_python" if embedder.provider_name in {"hashing", "fastembed"} else "cloud",
        )

    dim = embedder.dimension
    mat = np.zeros((len(tickets), dim), dtype=np.float32)
    for idx, t in enumerate(tickets):
        vec = cached.get(t.id)
        if vec is not None and len(vec) == dim:
            mat[idx] = vec
    return mat


def cluster_tickets_by_domain(
    db: Session,
    mode: str = "hybrid",
    similarity_threshold: float = 0.70,
    semantic_weight: float = 0.70,
    keyword_weight: float = 0.30,
    min_cluster_size: int = 2,
) -> list[dict]:
    """
    Categorize CLOSED/RESOLVED Incidents (excluding T/S service requests and OPEN tickets)
    reusing stored vectors in vector_chunks whenever available.
    """
    all_tickets: list[Ticket] = db.query(Ticket).all()
    closed_incidents = [
        t
        for t in all_tickets
        if not is_service_or_task(t.reference) and t.status.upper() in {"CLOSED", "RESOLVED"}
    ]
    if not closed_incidents:
        return []

    locked_cats: list[TicketCategory] = (
        db.query(TicketCategory).filter(TicketCategory.is_locked.is_(True)).all()
    )
    locked_names = {c.name for c in locked_cats}

    locked_by_name: dict[str, list[Ticket]] = defaultdict(list)
    unlocked_tickets: list[Ticket] = []
    for t in closed_incidents:
        if t.cluster_label and t.cluster_label in locked_names and not t.category_pending_approval:
            locked_by_name[t.cluster_label].append(t)
        else:
            t.cluster_label = None
            t.category_pending_approval = False
            unlocked_tickets.append(t)

    remaining_for_clustering: list[Ticket] = []
    active_locked = [cname for cname in locked_names if locked_by_name.get(cname)]
    if active_locked and unlocked_tickets:
        ref_tickets: list[Ticket] = []
        ref_cat_slices: dict[str, list[int]] = {}
        for cname in active_locked:
            start_idx = len(ref_tickets)
            c_tks = locked_by_name[cname]
            ref_tickets.extend(c_tks)
            ref_cat_slices[cname] = list(range(start_idx, len(ref_tickets)))

        ref_texts = [f"{rt.summary}. {strip_html(rt.description)[:400]}" for rt in ref_tickets]
        u_texts = [f"{ut.summary}. {strip_html(ut.description)[:400]}" for ut in unlocked_tickets]

        if mode in {"semantic", "hybrid"}:
            r_vecs = _get_or_embed_ticket_vectors(db, ref_tickets)
            u_vecs = _get_or_embed_ticket_vectors(db, unlocked_tickets)
            sim_dense_ru = np.clip(u_vecs @ r_vecs.T, 0.0, 1.0)
        else:
            sim_dense_ru = np.zeros((len(unlocked_tickets), len(ref_tickets)), dtype=np.float32)

        if mode in {"keyword", "hybrid"}:
            combined_kw, _ = _compute_tfidf_matrix(ref_texts + u_texts)
            if combined_kw.shape[1] > 0:
                r_kw = combined_kw[: len(ref_texts)]
                u_kw = combined_kw[len(ref_texts) :]
                sim_kw_ru = np.clip(u_kw @ r_kw.T, 0.0, 1.0)
            else:
                sim_kw_ru = np.zeros((len(unlocked_tickets), len(ref_tickets)), dtype=np.float32)
        else:
            sim_kw_ru = np.zeros((len(unlocked_tickets), len(ref_tickets)), dtype=np.float32)

        if mode == "semantic":
            sim_ru = sim_dense_ru
        elif mode == "keyword":
            sim_ru = sim_kw_ru
        else:
            total_w = max(1e-6, semantic_weight + keyword_weight)
            sim_ru = (semantic_weight * sim_dense_ru + keyword_weight * sim_kw_ru) / total_w

        for idx, ut in enumerate(unlocked_tickets):
            best_cat = None
            best_avg_sim = -1.0
            for cname, col_indices in ref_cat_slices.items():
                avg_sim = float(np.mean(sim_ru[idx, col_indices]))
                if avg_sim > best_avg_sim:
                    best_avg_sim = avg_sim
                    best_cat = cname
            if best_cat is not None and best_avg_sim >= similarity_threshold:
                ut.cluster_label = best_cat
                ut.category_pending_approval = True
                locked_by_name[best_cat].append(ut)
            else:
                remaining_for_clustering.append(ut)
    else:
        remaining_for_clustering = unlocked_tickets

    db.query(TicketCategory).filter(TicketCategory.is_locked.is_(False)).delete()
    db.flush()

    seen_labels: set[str] = set(locked_names)

    if remaining_for_clustering:
        texts = [f"{t.summary}. {strip_html(t.description)[:400]}" for t in remaining_for_clustering]
        if len(remaining_for_clustering) == 1:
            labels = [0]
        else:
            if mode in {"semantic", "hybrid"}:
                vecs = _get_or_embed_ticket_vectors(db, remaining_for_clustering)
                sim_dense = np.clip(vecs @ vecs.T, 0.0, 1.0)
            else:
                sim_dense = np.eye(len(remaining_for_clustering), dtype=np.float32)

            if mode in {"keyword", "hybrid"}:
                kw_mat, _ = _compute_tfidf_matrix(texts)
                if kw_mat.shape[1] > 0:
                    sim_kw = np.clip(kw_mat @ kw_mat.T, 0.0, 1.0)
                else:
                    sim_kw = np.eye(len(remaining_for_clustering), dtype=np.float32)
            else:
                sim_kw = np.eye(len(remaining_for_clustering), dtype=np.float32)

            if mode == "semantic":
                sim_matrix = sim_dense
            elif mode == "keyword":
                sim_matrix = sim_kw
            else:
                total_w = max(1e-6, semantic_weight + keyword_weight)
                sim_matrix = (semantic_weight * sim_dense + keyword_weight * sim_kw) / total_w

            np.fill_diagonal(sim_matrix, 1.0)
            labels = _average_linkage_clustering(sim_matrix, threshold=similarity_threshold)

        grouped: dict[int, list[Ticket]] = defaultdict(list)
        for t, lbl in zip(remaining_for_clustering, labels):
            grouped[int(lbl)].append(t)

        independent_tickets: list[Ticket] = []
        valid_groups: list[list[Ticket]] = []
        for group in grouped.values():
            if len(group) < min_cluster_size:
                independent_tickets.extend(group)
            else:
                valid_groups.append(group)

        valid_groups.sort(key=len, reverse=True)

        for group_tickets in valid_groups:
            group_texts = [f"{t.summary} {strip_html(t.description)[:250]}" for t in group_tickets]
            keywords = _top_tfidf_keywords(group_texts, top_n=3)
            kw_str = ", ".join(keywords) if keywords else "general"
            base_label = kw_str.title()
            cluster_label = base_label
            suffix = 2
            while cluster_label in seen_labels:
                cluster_label = f"{base_label} (#{suffix})"
                suffix += 1
            seen_labels.add(cluster_label)

            db.add(TicketCategory(name=cluster_label, is_locked=False, is_approved=False))
            for t in group_tickets:
                t.cluster_label = cluster_label
                t.category_pending_approval = False

        for t in independent_tickets:
            t.cluster_label = None
            t.category_pending_approval = False

    db.commit()
    return build_cluster_summaries(db)


def build_cluster_summaries(db: Session) -> list[dict]:
    """Build ClusterSummary dicts from TicketCategory + Ticket + SOPDoc."""
    cats = db.query(TicketCategory).all()
    cat_by_name = {c.name: c for c in cats}

    tickets = (
        db.query(Ticket)
        .options(
            load_only(
                Ticket.id,
                Ticket.reference,
                Ticket.summary,
                Ticket.cluster_label,
                Ticket.category_pending_approval,
            )
        )
        .filter(Ticket.cluster_label.is_not(None))
        .all()
    )
    tickets = [t for t in tickets if not is_service_or_task(t.reference)]

    grouped: dict[str, list[Ticket]] = defaultdict(list)
    for t in tickets:
        if t.cluster_label:
            grouped[t.cluster_label].append(t)

    for cname in cat_by_name:
        if cname not in grouped:
            grouped[cname] = []

    existing_sops = db.query(SOPDoc).all()
    sop_by_cluster = {s.cluster_label: s for s in existing_sops if s.cluster_label}

    out: list[dict] = []
    created_missing_cat = False
    for label, group in sorted(grouped.items(), key=lambda x: len(x[1]), reverse=True):
        cat_obj = cat_by_name.get(label)
        if cat_obj is None:
            cat_obj = TicketCategory(name=label, is_locked=False, is_approved=False)
            db.add(cat_obj)
            db.flush()
            cat_by_name[label] = cat_obj
            created_missing_cat = True
        sop_obj = sop_by_cluster.get(label)
        out.append(
            {
                "id": cat_obj.id,
                "cluster_label": label,
                "domain_item": "All Incidents",
                "ticket_count": len(group),
                "pending_count": sum(1 for t in group if t.category_pending_approval),
                "is_locked": cat_obj.is_locked,
                "is_approved": cat_obj.is_approved,
                "sample_references": [t.reference for t in group[:5]],
                "sample_summaries": [t.summary for t in group[:4]],
                "has_sop": sop_obj is not None,
                "sop_id": sop_obj.id if sop_obj else None,
                "sop_approved": sop_obj.is_approved if sop_obj else False,
            }
        )
    if created_missing_cat:
        db.commit()
    return out
