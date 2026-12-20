from datetime import datetime, timedelta
import hashlib
import json
import logging
import time
import uuid
from langchain_core.messages import SystemMessage
from langchain_core.prompts import ChatPromptTemplate, MessagesPlaceholder
from langsmith import traceable
from langsmith.run_helpers import get_current_run_tree
import numpy as np
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.ai.cost_tracker import compute_cost_usd, record_usage
from app.ai.guardrails import (
    GuardrailViolationError,
    apply_output_guardrails,
    redact_pii_and_secrets,
    validate_user_query_and_history,
)
from app.ai.indexer import is_service_or_task, strip_html
from app.ai.llm_client import get_llm
from app.ai.retriever import HybridRetriever
from app.config import get_settings
from app.db.models import AIResponseCache, Ticket
from app.schemas import SearchMatch
from app.security import check_daily_llm_cap

logger = logging.getLogger(__name__)

COPILOT_PROMPT_VERSION = "copilot-v1"
CHAT_PROMPT_VERSION = "chat-v1"

# Static prefix FIRST to maximize Groq KV prefix caching
_COPILOT_SYSTEM_PROMPT = """You are SupHub AI Copilot, an expert L1.5/L2 production support assistant.
Analyze the support ticket and retrieved context (Major Events, SOPs, and similar Tickets).
Rules:
1. Ground every root cause and step ONLY in the provided ticket details, logs, and retrieved context.
2. Cite sources inline using exact brackets: [Ticket #REF], [SOP: TITLE], or [Event: TITLE].
3. Never fabricate ticket references, SOPs, commands, or metrics.
4. Keep outputs concise, actionable, and safe for engineer review (human-in-the-loop).
5. Respond ONLY with valid JSON matching this exact schema:
{
  "summary": "2-3 sentence concise incident summary",
  "likely_root_causes": ["cause 1 with [citation]", "cause 2 with [citation]"],
  "diagnostic_steps": ["step 1", "step 2", "step 3"],
  "draft_update": "Polite, clear customer/IFS update draft",
  "handover_note": "Single-line shift handover note",
  "suggested_category": "Short 2-4 word incident category label"
}"""

_CHAT_SYSTEM_PROMPT = """You are SupHub AI Copilot answering follow-up questions about a specific support ticket.
Rules:
1. Answer ONLY using the provided ticket details, investigation logs, and retrieved context.
2. Cite sources inline using [Ticket #REF], [SOP: TITLE], or [Event: TITLE].
3. If the user asks about something unrelated to support/operations or not covered by the context, clearly state that it is out of scope or not found in the ticket context.
4. Keep answers concise and actionable. Do not fabricate facts or credentials."""


_COPILOT_PROMPT_TEMPLATE = ChatPromptTemplate.from_messages(
    [
        SystemMessage(content=_COPILOT_SYSTEM_PROMPT),
        ("human", "{ticket_and_context}"),
    ]
)

_CHAT_PROMPT_TEMPLATE = ChatPromptTemplate.from_messages(
    [
        SystemMessage(content=_CHAT_SYSTEM_PROMPT),
        ("human", "{ticket_and_context}"),
        MessagesPlaceholder(variable_name="history"),
        ("human", "Question: {question}"),
    ]
)


class CopilotStructuredOutput(BaseModel):
    summary: str = ""
    likely_root_causes: list[str] = Field(default_factory=list)
    diagnostic_steps: list[str] = Field(default_factory=list)
    draft_update: str = ""
    handover_note: str = ""
    suggested_category: str = ""


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _attach_trace_metadata(meta: dict) -> str:
    try:
        tree = get_current_run_tree()
        if tree is not None:
            tree.extra = tree.extra or {}
            tree.extra.setdefault("metadata", {}).update(meta)
            return str(tree.trace_id or tree.id or "")
    except Exception:
        pass
    return uuid.uuid4().hex


def _format_context_block(
    events: list[SearchMatch],
    sops: list[SearchMatch],
    tickets: list[SearchMatch],
) -> tuple[str, set[str], set[str], list[dict]]:
    """Format retrieved context with strict per-chunk char caps and collect allowed citations."""
    lines: list[str] = []
    allowed_refs: set[str] = set()
    allowed_titles: set[str] = set()
    sources: list[dict] = []

    if events:
        lines.append("=== RELATED MAJOR EVENTS / KNOWN ISSUES ===")
        for ev in events[:4]:
            snippet, _ = redact_pii_and_secrets(ev.snippet[:350])
            lines.append(f"- [Event: {ev.title}] (Score {ev.dense_score:.2f}): {snippet}")
            allowed_refs.add(ev.source_ref)
            allowed_titles.add(ev.title)
            sources.append({"doc_type": "major_event", "source_id": ev.source_id, "ref": ev.source_ref, "title": ev.title})

    if sops:
        lines.append("=== RELATED SOPs / RUNBOOKS ===")
        for sop in sops[:4]:
            snippet, _ = redact_pii_and_secrets(sop.snippet[:350])
            lines.append(f"- [SOP: {sop.title}] (Score {sop.dense_score:.2f}): {snippet}")
            allowed_refs.add(sop.source_ref)
            allowed_titles.add(sop.title)
            sources.append({"doc_type": "sop", "source_id": sop.source_id, "ref": sop.source_ref, "title": sop.title})

    if tickets:
        lines.append("=== SIMILAR HISTORICAL / ACTIVE TICKETS ===")
        for tk in tickets[:5]:
            snippet, _ = redact_pii_and_secrets(tk.snippet[:320])
            lines.append(f"- [Ticket #{tk.source_ref}] {tk.title} (Score {tk.dense_score:.2f}): {snippet}")
            allowed_refs.add(tk.source_ref)
            allowed_refs.add(f"#{tk.source_ref}")
            allowed_titles.add(tk.title)
            sources.append({"doc_type": "ticket", "source_id": tk.source_id, "ref": tk.source_ref, "title": tk.title})

    return "\n".join(lines) if lines else "No matching historical context found.", allowed_refs, allowed_titles, sources


def _ticket_sanitized_snapshot(ticket: Ticket) -> tuple[str, str, dict[str, int]]:
    """Build redacted ticket text and return (sanitized_text, content_hash, redaction_counts)."""
    raw_desc = strip_html(ticket.description)[:2500]
    raw_logs = "\n".join(
        f"- [{lg.log_type}] {strip_html(lg.content)[:400]}" for lg in ticket.logs[:10]
    )
    raw_block = (
        f"Ticket Reference: {ticket.reference}\n"
        f"Priority: {ticket.priority}\n"
        f"Item: {ticket.item_name}\n"
        f"Category: {ticket.category}\n"
        f"Status: {ticket.status}\n"
        f"Summary: {ticket.summary}\n"
        f"Description: {raw_desc}\n"
        + (f"Investigation Logs:\n{raw_logs}\n" if raw_logs else "")
    )
    sanitized, counts = redact_pii_and_secrets(raw_block)
    return sanitized, _sha256(sanitized), counts


def _retrieve_ticket_context(db: Session, ticket: Ticket, query_override: str | None = None):
    settings = get_settings()
    if query_override:
        query_text = query_override[:1000]
    elif is_service_or_task(ticket.reference) and ticket.logs:
        logs_text = " ".join(strip_html(lg.content) for lg in ticket.logs)
        query_text = f"{ticket.item_name} {ticket.summary} {logs_text[:500]}"
    else:
        query_text = f"{ticket.item_name} {ticket.category} {ticket.summary} {strip_html(ticket.description)[:400]}"

    retriever = HybridRetriever()
    q_vec = retriever.embed_query(db, query_text, ticket_id=ticket.id)
    embed_tokens = max(1, (len(query_text) + 3) // 4)

    events = retriever.search(
        db,
        query=query_text,
        doc_types=["major_event"],
        mode="hybrid",
        min_dense_override=settings.SOP_EVENT_CONTEXT_MIN_SCORE,
        allow_low_score_fallback=False,
        top_k=4,
        query_vector=q_vec,
    )
    sops = retriever.search(
        db,
        query=query_text,
        doc_types=["sop"],
        mode="hybrid",
        min_dense_override=settings.SOP_EVENT_CONTEXT_MIN_SCORE,
        allow_low_score_fallback=False,
        top_k=4,
        query_vector=q_vec,
    )
    tickets = retriever.search(
        db,
        query=query_text,
        doc_types=["ticket"],
        exclude_doc_type="ticket",
        exclude_source_id=ticket.id,
        mode="hybrid",
        min_dense_override=settings.TICKET_CONTEXT_MIN_SCORE,
        allow_low_score_fallback=False,
        top_k=5,
        query_vector=q_vec,
    )
    return events, sops, tickets, q_vec, embed_tokens


def _parse_copilot_json(raw_content: str) -> CopilotStructuredOutput:
    cleaned = raw_content.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip().startswith("```"):
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()
    try:
        data = json.loads(cleaned)
        return CopilotStructuredOutput.model_validate(data)
    except Exception:
        return CopilotStructuredOutput(
            summary=cleaned[:500] if cleaned else "Unable to parse structured AI summary.",
            likely_root_causes=[],
            diagnostic_steps=[],
            draft_update="",
            handover_note="",
            suggested_category="",
        )


@traceable(name="suphub.copilot.analyze", run_type="chain")
def run_ticket_copilot(
    db: Session,
    ticket: Ticket,
    user_id: str = "demo-admin",
    request_id: str = "",
) -> dict:
    """Run Human-in-the-Loop AI Ticket Copilot with exact cache, PII redaction, and cost tracking."""
    t0 = time.perf_counter()
    settings = get_settings()
    session_id = f"ticket-{ticket.reference}"

    ticket_text, ticket_hash, pii_counts = _ticket_sanitized_snapshot(ticket)
    events, sops, related_tickets, _, embed_tokens = _retrieve_ticket_context(db, ticket)
    context_text, allowed_refs, allowed_titles, sources = _format_context_block(events, sops, related_tickets)
    allowed_refs.add(ticket.reference)
    allowed_refs.add(f"#{ticket.reference}")

    context_hash = _sha256(context_text)
    exact_key = _sha256(f"{ticket.id}:{ticket_hash}:{context_hash}:{COPILOT_PROMPT_VERSION}")

    now = datetime.utcnow()
    cached_row = (
        db.query(AIResponseCache)
        .filter(AIResponseCache.exact_key == exact_key, AIResponseCache.expires_at > now)
        .first()
    )

    if cached_row is not None:
        cached_row.hit_count += 1
        latency_ms = int((time.perf_counter() - t0) * 1000)
        payload = json.loads(cached_row.response_json)
        trace_id = _attach_trace_metadata(
            {
                "session_id": session_id,
                "outcome": "exact_hit",
                "cache_status": "EXACT HIT",
                "cost_actual_usd": 0.0,
                "cost_shadow_usd": 0.0,
                "embedding_tokens": embed_tokens,
                "is_estimated": False,
                "latency_ms": latency_ms,
                "pii_redacted": sum(pii_counts.values()),
            }
        )
        record_usage(
            db,
            operation="copilot",
            outcome="exact_hit",
            provider="cache",
            model_id=settings.LLM_MODEL,
            latency_ms=latency_ms,
            ticket_id=ticket.id,
            request_id=request_id,
            session_id=session_id,
            trace_id=trace_id,
            created_by_user_id=user_id,
        )
        db.commit()
        payload["telemetry"] = {
            "cache_status": "EXACT HIT",
            "cache_similarity": 1.0,
            "guardrails": payload.get("telemetry", {}).get("guardrails", {
                "pii_redacted_input": pii_counts,
                "destructive_command_warning": False,
                "destructive_banner": None,
                "unverified_citations": [],
            }),
            "token_usage": {"prompt_tokens": 0, "cached_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "is_estimated": False},
            "embedding_usage": {"tokens": embed_tokens},
            "cost": {"actual_cost_usd": 0.0, "shadow_cost_usd": 0.0},
            "latency_ms": latency_ms,
            "trace_id": trace_id,
            "session_id": session_id,
        }
        return payload

    # Cache miss -> enforce daily LLM cap before calling Groq
    check_daily_llm_cap(db)

    llm = get_llm()
    user_prompt = f"{ticket_text}\n{context_text}"
    llm_res = llm.chat_lcel(
        prompt=_COPILOT_PROMPT_TEMPLATE,
        variables={"ticket_and_context": user_prompt},
        temperature=0.0,
        max_tokens=settings.LLM_MAX_TOKENS,
        json_mode=True,
    )
    parsed = _parse_copilot_json(llm_res.content)

    # Output guardrails BEFORE caching/returning
    flat_fields = [
        parsed.summary,
        parsed.draft_update,
        parsed.handover_note,
        parsed.suggested_category,
        *parsed.likely_root_causes,
        *parsed.diagnostic_steps,
    ]
    sanitized_fields, out_report = apply_output_guardrails(
        flat_fields, allowed_refs=allowed_refs, allowed_titles=allowed_titles
    )
    n_causes = len(parsed.likely_root_causes)
    parsed.summary = sanitized_fields[0]
    parsed.draft_update = sanitized_fields[1]
    parsed.handover_note = sanitized_fields[2]
    parsed.suggested_category = sanitized_fields[3]
    parsed.likely_root_causes = sanitized_fields[4 : 4 + n_causes]
    parsed.diagnostic_steps = sanitized_fields[4 + n_causes :]

    latency_ms = int((time.perf_counter() - t0) * 1000)
    actual_usd, shadow_usd = compute_cost_usd(
        db,
        model_id=llm_res.model,
        prompt_tokens=llm_res.prompt_tokens,
        cached_tokens=llm_res.cached_tokens,
        completion_tokens=llm_res.completion_tokens,
    )
    trace_id = _attach_trace_metadata(
        {
            "session_id": session_id,
            "outcome": "miss",
            "cache_status": "MISS",
            "cost_actual_usd": actual_usd,
            "cost_shadow_usd": shadow_usd,
            "embedding_tokens": embed_tokens,
            "is_estimated": llm_res.is_estimated,
            "latency_ms": latency_ms,
            "pii_redacted": sum(pii_counts.values()) + out_report.pii_redacted_in_output,
        }
    )

    record_usage(
        db,
        operation="copilot",
        outcome="miss",
        provider=llm_res.provider,
        model_id=llm_res.model,
        prompt_tokens=llm_res.prompt_tokens,
        cached_tokens=llm_res.cached_tokens,
        completion_tokens=llm_res.completion_tokens,
        is_estimated=llm_res.is_estimated,
        latency_ms=latency_ms,
        ticket_id=ticket.id,
        request_id=request_id,
        session_id=session_id,
        trace_id=trace_id,
        created_by_user_id=user_id,
    )

    result_payload = {
        "ticket_id": ticket.id,
        "reference": ticket.reference,
        "summary": parsed.summary,
        "likely_root_causes": parsed.likely_root_causes,
        "diagnostic_steps": parsed.diagnostic_steps,
        "draft_update": parsed.draft_update,
        "handover_note": parsed.handover_note,
        "suggested_category": parsed.suggested_category,
        "sources": sources,
        "telemetry": {
            "cache_status": "MISS",
            "cache_similarity": 0.0,
            "guardrails": {
                "pii_redacted_input": pii_counts,
                "pii_redacted_output": out_report.pii_redacted_in_output,
                "destructive_command_warning": out_report.destructive_command_warning,
                "destructive_banner": out_report.destructive_banner,
                "unverified_citations": out_report.unverified_citations,
            },
            "token_usage": {
                "prompt_tokens": llm_res.prompt_tokens,
                "cached_tokens": llm_res.cached_tokens,
                "completion_tokens": llm_res.completion_tokens,
                "total_tokens": llm_res.total_tokens,
                "is_estimated": llm_res.is_estimated,
            },
            "embedding_usage": {"tokens": embed_tokens},
            "cost": {"actual_cost_usd": actual_usd, "shadow_cost_usd": shadow_usd},
            "latency_ms": latency_ms,
            "trace_id": trace_id,
            "session_id": session_id,
        },
    }

    db.add(
        AIResponseCache(
            exact_key=exact_key,
            ticket_id=ticket.id,
            prompt_version=COPILOT_PROMPT_VERSION,
            question_text=f"copilot:{ticket.reference}",
            question_embedding=None,
            response_json=json.dumps(result_payload),
            sources_json=json.dumps(sources),
            hit_count=0,
            expires_at=now + timedelta(hours=settings.CACHE_TTL_HOURS),
        )
    )
    db.commit()
    return result_payload


@traceable(name="suphub.copilot.chat", run_type="chain")
def run_ticket_copilot_chat(
    db: Session,
    ticket: Ticket,
    question: str,
    chat_history: list[dict[str, str]] | None = None,
    user_id: str = "demo-admin",
    request_id: str = "",
) -> dict:
    """Grounded follow-up Q&A for a ticket with two-tier exact + semantic cache."""
    t0 = time.perf_counter()
    settings = get_settings()
    session_id = f"ticket-{ticket.reference}"
    is_multiturn = bool(chat_history)

    try:
        redacted_q, redacted_history, pii_counts = validate_user_query_and_history(
            question, chat_history
        )
    except GuardrailViolationError as exc:
        latency_ms = int((time.perf_counter() - t0) * 1000)
        trace_id = _attach_trace_metadata(
            {"session_id": session_id, "outcome": "blocked", "blocked_code": exc.code}
        )
        record_usage(
            db,
            operation="blocked",
            outcome="blocked",
            blocked_code=exc.code,
            provider="guardrails",
            model_id=settings.LLM_MODEL,
            latency_ms=latency_ms,
            is_multiturn=is_multiturn,
            ticket_id=ticket.id,
            request_id=request_id,
            session_id=session_id,
            trace_id=trace_id,
            created_by_user_id=user_id,
        )
        db.commit()
        raise

    ticket_text, ticket_hash, t_pii = _ticket_sanitized_snapshot(ticket)
    for k, v in t_pii.items():
        pii_counts[k] = pii_counts.get(k, 0) + v

    now = datetime.utcnow()
    exact_key = _sha256(f"{ticket.id}:{ticket_hash}:{redacted_q.lower()}:{CHAT_PROMPT_VERSION}")
    q_vec: np.ndarray | None = None
    embed_tokens = 0

    if not is_multiturn:
        exact_row = (
            db.query(AIResponseCache)
            .filter(AIResponseCache.exact_key == exact_key, AIResponseCache.expires_at > now)
            .first()
        )
        if exact_row is not None:
            exact_row.hit_count += 1
            latency_ms = int((time.perf_counter() - t0) * 1000)
            cached_data = json.loads(exact_row.response_json)
            trace_id = _attach_trace_metadata(
                {
                    "session_id": session_id,
                    "outcome": "exact_hit",
                    "cache_status": "EXACT HIT",
                    "cost_actual_usd": 0.0,
                    "cost_shadow_usd": 0.0,
                    "embedding_tokens": 0,
                    "is_estimated": False,
                    "latency_ms": latency_ms,
                    "pii_redacted": sum(pii_counts.values()),
                }
            )
            record_usage(
                db,
                operation="copilot_chat",
                outcome="exact_hit",
                provider="cache",
                model_id=settings.LLM_MODEL,
                latency_ms=latency_ms,
                ticket_id=ticket.id,
                request_id=request_id,
                session_id=session_id,
                trace_id=trace_id,
                created_by_user_id=user_id,
            )
            db.commit()
            cached_data["telemetry"] = {
                **cached_data.get("telemetry", {}),
                "cache_status": "EXACT HIT",
                "cache_similarity": 1.0,
                "token_usage": {"prompt_tokens": 0, "cached_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "is_estimated": False},
                "embedding_usage": {"tokens": 0},
                "cost": {"actual_cost_usd": 0.0, "shadow_cost_usd": 0.0},
                "latency_ms": latency_ms,
                "trace_id": trace_id,
                "session_id": session_id,
            }
            return cached_data

        # Semantic cache check
        retriever = HybridRetriever()
        q_vec = retriever.embed_query(db, redacted_q, ticket_id=ticket.id)
        embed_tokens = max(1, (len(redacted_q) + 3) // 4)

        sem_candidates = (
            db.query(AIResponseCache)
            .filter(
                AIResponseCache.ticket_id == ticket.id,
                AIResponseCache.prompt_version == CHAT_PROMPT_VERSION,
                AIResponseCache.expires_at > now,
                AIResponseCache.question_embedding.is_not(None),
            )
            .all()
        )
        best_row = None
        best_sim = -1.0
        for cand in sem_candidates:
            if cand.question_embedding is None:
                continue
            c_vec = np.asarray(cand.question_embedding, dtype=np.float32)
            if len(c_vec) != len(q_vec):
                continue
            sim = float(np.dot(q_vec, c_vec))
            if sim > best_sim:
                best_sim = sim
                best_row = cand

        if best_row is not None and best_sim >= settings.CACHE_SIMILARITY_THRESHOLD:
            best_row.hit_count += 1
            latency_ms = int((time.perf_counter() - t0) * 1000)
            cached_data = json.loads(best_row.response_json)
            trace_id = _attach_trace_metadata(
                {
                    "session_id": session_id,
                    "outcome": "semantic_hit",
                    "cache_status": "SEMANTIC HIT",
                    "cache_similarity": round(best_sim, 4),
                    "cost_actual_usd": 0.0,
                    "cost_shadow_usd": 0.0,
                    "embedding_tokens": embed_tokens,
                    "is_estimated": True,
                    "latency_ms": latency_ms,
                    "pii_redacted": sum(pii_counts.values()),
                }
            )
            record_usage(
                db,
                operation="copilot_chat",
                outcome="semantic_hit",
                provider="cache",
                model_id=settings.LLM_MODEL,
                latency_ms=latency_ms,
                ticket_id=ticket.id,
                request_id=request_id,
                session_id=session_id,
                trace_id=trace_id,
                created_by_user_id=user_id,
            )
            db.commit()
            cached_data["telemetry"] = {
                **cached_data.get("telemetry", {}),
                "cache_status": "SEMANTIC HIT",
                "cache_similarity": round(best_sim, 4),
                "token_usage": {"prompt_tokens": 0, "cached_tokens": 0, "completion_tokens": 0, "total_tokens": 0, "is_estimated": False},
                "embedding_usage": {"tokens": embed_tokens},
                "cost": {"actual_cost_usd": 0.0, "shadow_cost_usd": 0.0},
                "latency_ms": latency_ms,
                "trace_id": trace_id,
                "session_id": session_id,
            }
            return cached_data

    # Cache miss or multi-turn -> check daily LLM cap
    check_daily_llm_cap(db)

    events, sops, related_tickets, _, ctx_embed_tokens = _retrieve_ticket_context(
        db, ticket, query_override=f"{ticket.summary} {redacted_q}"
    )
    embed_tokens += ctx_embed_tokens
    context_text, allowed_refs, allowed_titles, sources = _format_context_block(events, sops, related_tickets)
    allowed_refs.add(ticket.reference)
    allowed_refs.add(f"#{ticket.reference}")

    history_tuples = [("human" if t["role"] == "user" else "ai", t["content"]) for t in redacted_history]

    llm = get_llm()
    llm_res = llm.chat_lcel(
        prompt=_CHAT_PROMPT_TEMPLATE,
        variables={
            "ticket_and_context": f"{ticket_text}\n{context_text}",
            "history": history_tuples,
            "question": redacted_q,
        },
        temperature=0.0,
        max_tokens=settings.LLM_MAX_TOKENS,
        json_mode=False,
    )

    sanitized_list, out_report = apply_output_guardrails(
        [llm_res.content], allowed_refs=allowed_refs, allowed_titles=allowed_titles
    )
    answer = sanitized_list[0]

    latency_ms = int((time.perf_counter() - t0) * 1000)
    actual_usd, shadow_usd = compute_cost_usd(
        db,
        model_id=llm_res.model,
        prompt_tokens=llm_res.prompt_tokens,
        cached_tokens=llm_res.cached_tokens,
        completion_tokens=llm_res.completion_tokens,
    )
    outcome = "bypassed" if is_multiturn else "miss"
    cache_status = "BYPASSED (MULTI-TURN)" if is_multiturn else "MISS"
    trace_id = _attach_trace_metadata(
        {
            "session_id": session_id,
            "outcome": outcome,
            "cache_status": cache_status,
            "cost_actual_usd": actual_usd,
            "cost_shadow_usd": shadow_usd,
            "embedding_tokens": embed_tokens,
            "is_estimated": llm_res.is_estimated,
            "latency_ms": latency_ms,
            "pii_redacted": sum(pii_counts.values()) + out_report.pii_redacted_in_output,
        }
    )

    record_usage(
        db,
        operation="copilot_chat",
        outcome="miss",
        provider=llm_res.provider,
        model_id=llm_res.model,
        prompt_tokens=llm_res.prompt_tokens,
        cached_tokens=llm_res.cached_tokens,
        completion_tokens=llm_res.completion_tokens,
        is_estimated=llm_res.is_estimated,
        latency_ms=latency_ms,
        is_multiturn=is_multiturn,
        ticket_id=ticket.id,
        request_id=request_id,
        session_id=session_id,
        trace_id=trace_id,
        created_by_user_id=user_id,
    )

    response_payload = {
        "ticket_id": ticket.id,
        "reference": ticket.reference,
        "answer": answer,
        "sources": sources,
        "telemetry": {
            "cache_status": cache_status,
            "cache_similarity": 0.0,
            "guardrails": {
                "pii_redacted_input": pii_counts,
                "pii_redacted_output": out_report.pii_redacted_in_output,
                "destructive_command_warning": out_report.destructive_command_warning,
                "destructive_banner": out_report.destructive_banner,
                "unverified_citations": out_report.unverified_citations,
            },
            "token_usage": {
                "prompt_tokens": llm_res.prompt_tokens,
                "cached_tokens": llm_res.cached_tokens,
                "completion_tokens": llm_res.completion_tokens,
                "total_tokens": llm_res.total_tokens,
                "is_estimated": llm_res.is_estimated,
            },
            "embedding_usage": {"tokens": embed_tokens},
            "cost": {"actual_cost_usd": actual_usd, "shadow_cost_usd": shadow_usd},
            "latency_ms": latency_ms,
            "trace_id": trace_id,
            "session_id": session_id,
        },
    }

    if not is_multiturn and q_vec is not None:
        db.add(
            AIResponseCache(
                exact_key=exact_key,
                ticket_id=ticket.id,
                prompt_version=CHAT_PROMPT_VERSION,
                question_text=redacted_q,
                question_embedding=q_vec.tolist(),
                response_json=json.dumps(response_payload),
                sources_json=json.dumps(sources),
                hit_count=0,
                expires_at=now + timedelta(hours=settings.CACHE_TTL_HOURS),
            )
        )
    db.commit()
    return response_payload
