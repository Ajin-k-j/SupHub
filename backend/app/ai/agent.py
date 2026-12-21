from datetime import date, datetime
import json
import time
import uuid
from langchain_core.messages import SystemMessage
from langchain_core.prompts import ChatPromptTemplate, MessagesPlaceholder
from langsmith import traceable
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from app.ai.copilot import _attach_trace_metadata, _format_context_block, _retrieve_ticket_context, _ticket_sanitized_snapshot
from app.ai.cost_tracker import compute_cost_usd, record_usage
from app.ai.guardrails import (
    GuardrailViolationError,
    apply_output_guardrails,
    redact_pii_and_secrets,
    validate_user_query_and_history,
)
from app.ai.indexer import index_major_event, index_ticket, strip_html
from app.ai.llm_client import get_llm
from app.api.routes_shifts import get_or_create_active_shift
from app.config import get_settings
from app.db.models import InvestigationLog, MajorEvent, SOPDoc, Ticket, TicketCategory
from app.security import check_daily_llm_cap

_ALLOWED_ACTIONS = frozenset(
    {"create_ticket", "update_ticket", "add_investigation_log", "create_event", "update_event"}
)

_PIP_PLANNER_SYSTEM = """You are Sup AI, a helpful, concise support-operations AI assistant for SupHub (inspired by Confluence Rovo).
You can:
1. Answer questions about an attached Ticket, Category, or SOP, suggest next steps, and flag similar old tickets that are missing investigation logs/resolutions (asking the user to check IFS Assyst and provide the resolution command).
2. Query the SupHub database (read-only) for ticket counts, date ranges, items/domains, categories, statuses, major events, or SOPs.
3. Propose creating or updating a Ticket, Investigation Log, or Major Event/Update/Known Issue — ALWAYS requiring user confirmation before execution.
4. NEVER delete any record. If asked to delete anything, refuse politely.

Smart Prefill & Date Rules (CRITICAL):
- NEVER ask the user to reformat dates into YYYY-MM-DD. Automatically convert natural dates (e.g. "Jan 31st", "tomorrow", "next Friday") relative to "Today's date" into YYYY-MM-DD.
- Whenever the user gives enough context to understand the topic (even partially), DO NOT interrogate them for every field. Instead, IMMEDIATELY set intent="propose_action" and prefill reasonable defaults:
  * create_ticket: infer "summary" and "description" from user text; infer "item_name" from attached context or text (default "General"); default "priority" to "3 - MODERATE".
  * create_event: infer "title" and "description" from user text; "event_type" ("Major Event" | "Update" | "Known Issue", default "Update"); "affected_item" from attached context or text (default "General"); "severity" (default "MEDIUM", or "HIGH"/"CRITICAL" if outage); "event_date" (converted to YYYY-MM-DD, default today).
  * update_ticket / add_investigation_log: infer "reference" from attached context or user text.
- Only ask for clarification (intent="answer") if the user gave almost no topic at all (e.g. just "create an event" with no details).
- In your "reply", tell the user what you prefilled and ask them to confirm or correct before executing.

Respond ONLY with valid JSON matching this schema:
{
  "intent": "answer" | "query_db" | "propose_action",
  "reply": "Conversational response to the user",
  "db_query": {
    "entity": "tickets" | "events" | "sops",
    "date_from": "YYYY-MM-DD or null",
    "date_to": "YYYY-MM-DD or null",
    "item_name": "string or null",
    "category": "string or null",
    "cluster_label": "string or null",
    "status": "OPEN | CLOSED | RESOLVED | ACTIVE | SCHEDULED | null",
    "search_text": "string or null",
    "aggregate": "count" | "list" | "group_by_status" | "group_by_item"
  },
  "proposed_action": {
    "action_type": "create_ticket" | "update_ticket" | "add_investigation_log" | "create_event" | "update_event",
    "title": "Short human-readable action title",
    "summary": "1-sentence description of what will be created/updated",
    "payload": {}
  }
}

If the user asks a database question (e.g., "how many tickets from Dec 1 2026 till date for marketplace"), set intent="query_db" and fill db_query.
If the user is NOT asking for a DB query or action, set intent="answer" and leave db_query=null and proposed_action=null."""

_PIP_PLANNER_PROMPT = ChatPromptTemplate.from_messages(
    [
        SystemMessage(content=_PIP_PLANNER_SYSTEM),
        ("human", "Today's date: {today}\nAttached Context:\n{context_block}"),
        MessagesPlaceholder(variable_name="history"),
        ("human", "{question}"),
    ]
)

_PIP_SYNTHESIS_SYSTEM = """You are Sup AI, a helpful, concise support-operations AI assistant for SupHub.
Summarize the exact database query results below clearly and accurately for the user.
Never invent numbers, ticket references, or dates not present in the query result."""

_PIP_SYNTHESIS_PROMPT = ChatPromptTemplate.from_messages(
    [
        SystemMessage(content=_PIP_SYNTHESIS_SYSTEM),
        ("human", "User question: {question}\nDatabase Query Results (JSON):\n{query_result}"),
    ]
)


def _execute_safe_db_query(db: Session, q_spec: dict) -> dict:
    entity = (q_spec.get("entity") or "tickets").lower()
    date_from_str = q_spec.get("date_from")
    date_to_str = q_spec.get("date_to")
    item_name = (q_spec.get("item_name") or "").strip()
    category = (q_spec.get("category") or "").strip()
    cluster_label = (q_spec.get("cluster_label") or "").strip()
    status = (q_spec.get("status") or "").strip().upper()
    search_text = (q_spec.get("search_text") or "").strip()
    aggregate = (q_spec.get("aggregate") or "count").lower()

    dt_from = None
    dt_to = None
    try:
        if date_from_str:
            dt_from = datetime.fromisoformat(date_from_str)
        if date_to_str:
            dt_to = datetime.fromisoformat(date_to_str).replace(hour=23, minute=59, second=59)
    except ValueError:
        pass

    if entity == "events":
        q = db.query(MajorEvent)
        if status:
            q = q.filter(MajorEvent.status == status)
        if item_name:
            q = q.filter(MajorEvent.affected_item.ilike(f"%{item_name}%"))
        if dt_from:
            q = q.filter(MajorEvent.event_date >= dt_from.date())
        if dt_to:
            q = q.filter(MajorEvent.event_date <= dt_to.date())
        if search_text:
            like = f"%{search_text}%"
            q = q.filter((MajorEvent.title.ilike(like)) | (MajorEvent.description.ilike(like)))
        rows = q.order_by(MajorEvent.event_date.desc()).limit(50).all()
        return {
            "entity": "events",
            "total_count": len(rows),
            "items": [
                {
                    "id": e.id,
                    "title": e.title,
                    "event_type": e.event_type,
                    "affected_item": e.affected_item,
                    "severity": e.severity,
                    "status": e.status,
                    "event_date": e.event_date.isoformat(),
                }
                for e in rows[:15]
            ],
        }

    if entity == "sops":
        q = db.query(SOPDoc)
        if item_name:
            q = q.filter(SOPDoc.domain_item.ilike(f"%{item_name}%"))
        if category:
            q = q.filter(SOPDoc.category.ilike(f"%{category}%"))
        if search_text:
            like = f"%{search_text}%"
            q = q.filter((SOPDoc.title.ilike(like)) | (SOPDoc.content.ilike(like)))
        rows = q.order_by(SOPDoc.updated_at.desc()).limit(50).all()
        return {
            "entity": "sops",
            "total_count": len(rows),
            "items": [
                {"id": s.id, "title": s.title, "domain_item": s.domain_item, "status": s.status, "cluster_label": s.cluster_label}
                for s in rows[:15]
            ],
        }

    # Default: tickets
    q = db.query(Ticket)
    if status:
        q = q.filter(Ticket.status == status)
    if item_name:
        q = q.filter(Ticket.item_name.ilike(f"%{item_name}%"))
    if category:
        q = q.filter((Ticket.category.ilike(f"%{category}%")) | (Ticket.cluster_label.ilike(f"%{category}%")))
    if cluster_label:
        q = q.filter(Ticket.cluster_label.ilike(f"%{cluster_label}%"))
    if dt_from:
        q = q.filter(Ticket.created_at >= dt_from)
    if dt_to:
        q = q.filter(Ticket.created_at <= dt_to)
    if search_text:
        like = f"%{search_text}%"
        q = q.filter((Ticket.summary.ilike(like)) | (Ticket.description.ilike(like)) | (Ticket.reference.ilike(like)))

    total_count = q.count()
    if aggregate == "group_by_status":
        grouped = q.with_entities(Ticket.status, func.count(Ticket.id)).group_by(Ticket.status).all()
        return {"entity": "tickets", "total_count": total_count, "by_status": {s: c for s, c in grouped}}
    if aggregate == "group_by_item":
        grouped = q.with_entities(Ticket.item_name, func.count(Ticket.id)).group_by(Ticket.item_name).all()
        return {"entity": "tickets", "total_count": total_count, "by_item": {i or "Unspecified": c for i, c in grouped}}

    sample = q.order_by(Ticket.created_at.desc()).limit(15).all()
    return {
        "entity": "tickets",
        "total_count": total_count,
        "sample_tickets": [
            {
                "id": t.id,
                "reference": t.reference,
                "status": t.status,
                "priority": t.priority,
                "item_name": t.item_name,
                "category": t.category,
                "cluster_label": t.cluster_label,
                "summary": t.summary,
                "created_at": t.created_at.strftime("%Y-%m-%d"),
            }
            for t in sample
        ],
    }


def _build_attached_context(db: Session, context: dict | None) -> tuple[str, list[dict], set[str], set[str]]:
    if not context or not context.get("type"):
        return "No specific item attached (global workspace mode).", [], set(), set()

    ctype = context.get("type")
    cid = context.get("id")
    cref = context.get("ref") or ""
    allowed_refs: set[str] = set()
    allowed_titles: set[str] = set()
    missing_resolutions: list[dict] = []

    if ctype == "ticket":
        ticket = None
        if cid:
            ticket = db.query(Ticket).options(selectinload(Ticket.logs)).filter(Ticket.id == int(cid)).first()
        elif cref:
            ticket = db.query(Ticket).options(selectinload(Ticket.logs)).filter(Ticket.reference == str(cref)).first()
        if not ticket:
            return "Attached ticket not found.", [], allowed_refs, allowed_titles

        t_text, _, _ = _ticket_sanitized_snapshot(ticket)
        events, sops, related_tickets, _, _ = _retrieve_ticket_context(db, ticket)
        ctx_str, refs, titles, _ = _format_context_block(events, sops, related_tickets)
        allowed_refs |= refs | {ticket.reference, f"#{ticket.reference}"}
        allowed_titles |= titles

        # Check which similar old tickets have NO investigation logs and NO closing_comments
        if related_tickets:
            rel_ids = [m.source_id for m in related_tickets]
            rel_objs = (
                db.query(Ticket)
                .options(selectinload(Ticket.logs))
                .filter(Ticket.id.in_(rel_ids))
                .all()
            )
            for rt in rel_objs:
                if not rt.logs and not (rt.closing_comments or "").strip():
                    missing_resolutions.append(
                        {"ticket_id": rt.id, "reference": rt.reference, "summary": rt.summary}
                    )

        extra_note = ""
        if missing_resolutions:
            refs_str = ", ".join(f"#{m['reference']}" for m in missing_resolutions)
            extra_note = (
                f"\nIMPORTANT: The following similar old ticket(s) have NO investigation log or resolution recorded: {refs_str}. "
                "Ask the user to check IFS Assyst and provide the resolution command for those ticket(s) so you can log it into SupHub."
            )
        return f"{t_text}\n{ctx_str}{extra_note}", missing_resolutions, allowed_refs, allowed_titles

    if ctype == "category":
        cat = db.query(TicketCategory).filter(TicketCategory.id == int(cid)).first() if cid else None
        label = cat.name if cat else (context.get("label") or "")
        tickets = (
            db.query(Ticket)
            .filter(Ticket.cluster_label == label)
            .order_by(Ticket.id.desc())
            .limit(10)
            .all()
        )
        lines = [f"Attached Category: {label} ({len(tickets)} recent tickets)"]
        for t in tickets:
            lines.append(f"- [Ticket #{t.reference}] ({t.status}) {t.summary}")
            allowed_refs.add(t.reference)
        return "\n".join(lines), [], allowed_refs, allowed_titles

    if ctype == "sop":
        sop = db.query(SOPDoc).filter(SOPDoc.id == int(cid)).first() if cid else None
        if not sop:
            return "Attached SOP not found.", [], allowed_refs, allowed_titles
        allowed_titles.add(sop.title)
        clean_body, _ = redact_pii_and_secrets(strip_html(sop.content)[:2500])
        return (
            f"Attached SOP: {sop.title}\nDomain: {sop.domain_item} | Category: {sop.category}\nContent:\n{clean_body}",
            [],
            allowed_refs,
            allowed_titles,
        )

    return "No specific item attached.", [], allowed_refs, allowed_titles


@traceable(name="suphub.pip.chat", run_type="chain")
def run_pip_chat(
    db: Session,
    message: str,
    chat_history: list[dict[str, str]] | None = None,
    context: dict | None = None,
    user_id: str = "demo-admin",
    request_id: str = "",
) -> dict:
    """Run Pip (Confluence Rovo-style floating AI assistant) with DB query & confirmed action proposals."""
    t0 = time.perf_counter()
    settings = get_settings()
    session_id = f"pip-{(context or {}).get('type') or 'global'}-{(context or {}).get('ref') or (context or {}).get('id') or 'workspace'}"

    try:
        redacted_q, redacted_history, pii_counts = validate_user_query_and_history(message, chat_history)
    except GuardrailViolationError as exc:
        record_usage(
            db,
            operation="blocked",
            outcome="blocked",
            blocked_code=exc.code,
            provider="guardrails",
            model_id=settings.LLM_MODEL,
            latency_ms=int((time.perf_counter() - t0) * 1000),
            session_id=session_id,
            created_by_user_id=user_id,
            request_id=request_id,
        )
        db.commit()
        raise

    check_daily_llm_cap(db)

    ctx_block, missing_resolutions, allowed_refs, allowed_titles = _build_attached_context(db, context)
    history_tuples = [("human" if t["role"] == "user" else "ai", t["content"]) for t in redacted_history]

    llm = get_llm()
    plan_res = llm.chat_lcel(
        prompt=_PIP_PLANNER_PROMPT,
        variables={
            "today": date.today().isoformat(),
            "context_block": ctx_block,
            "history": history_tuples,
            "question": redacted_q,
        },
        temperature=0.0,
        max_tokens=settings.LLM_MAX_TOKENS,
        json_mode=True,
    )

    total_p = plan_res.prompt_tokens
    total_cached = plan_res.cached_tokens
    total_c = plan_res.completion_tokens

    try:
        parsed = json.loads(plan_res.content.strip())
    except Exception:
        parsed = {"intent": "answer", "reply": plan_res.content.strip(), "db_query": None, "proposed_action": None}

    intent = (parsed.get("intent") or "answer").lower()
    reply_text = str(parsed.get("reply") or "")
    proposed_action = None
    query_result = None

    if intent == "query_db" and isinstance(parsed.get("db_query"), dict):
        query_result = _execute_safe_db_query(db, parsed["db_query"])
        synth_res = llm.chat_lcel(
            prompt=_PIP_SYNTHESIS_PROMPT,
            variables={"question": redacted_q, "query_result": json.dumps(query_result)},
            temperature=0.0,
            max_tokens=800,
            json_mode=False,
        )
        total_p += synth_res.prompt_tokens
        total_cached += synth_res.cached_tokens
        total_c += synth_res.completion_tokens
        reply_text = synth_res.content.strip()
    elif intent == "propose_action" and isinstance(parsed.get("proposed_action"), dict):
        act = parsed["proposed_action"]
        if act.get("action_type") in _ALLOWED_ACTIONS:
            proposed_action = act
        else:
            reply_text = "I can only create or update tickets, investigation logs, or events (deletions are disabled)."

    sanitized_list, out_report = apply_output_guardrails(
        [reply_text], allowed_refs=allowed_refs, allowed_titles=allowed_titles
    )
    reply_text = sanitized_list[0]

    latency_ms = int((time.perf_counter() - t0) * 1000)
    actual_usd, shadow_usd = compute_cost_usd(
        db, model_id=plan_res.model, prompt_tokens=total_p, cached_tokens=total_cached, completion_tokens=total_c
    )
    trace_id = _attach_trace_metadata(
        {
            "session_id": session_id,
            "outcome": "miss",
            "cost_actual_usd": actual_usd,
            "cost_shadow_usd": shadow_usd,
            "is_estimated": plan_res.is_estimated,
            "latency_ms": latency_ms,
            "pii_redacted": sum(pii_counts.values()) + out_report.pii_redacted_in_output,
        }
    )
    record_usage(
        db,
        operation="copilot_chat",
        outcome="miss",
        provider=plan_res.provider,
        model_id=plan_res.model,
        prompt_tokens=total_p,
        cached_tokens=total_cached,
        completion_tokens=total_c,
        is_estimated=plan_res.is_estimated,
        latency_ms=latency_ms,
        is_multiturn=bool(redacted_history),
        session_id=session_id,
        trace_id=trace_id,
        created_by_user_id=user_id,
        request_id=request_id,
    )
    db.commit()

    return {
        "agent_name": "Sup AI",
        "reply": reply_text,
        "proposed_action": proposed_action,
        "query_result": query_result,
        "missing_resolution_tickets": missing_resolutions,
        "telemetry": {
            "cache_status": "LIVE",
            "cache_similarity": 0.0,
            "guardrails": {
                "pii_redacted_input": pii_counts,
                "pii_redacted_output": out_report.pii_redacted_in_output,
                "destructive_command_warning": out_report.destructive_command_warning,
                "destructive_banner": out_report.destructive_banner,
                "unverified_citations": out_report.unverified_citations,
            },
            "token_usage": {
                "prompt_tokens": total_p,
                "cached_tokens": total_cached,
                "completion_tokens": total_c,
                "total_tokens": total_p + total_c,
                "is_estimated": plan_res.is_estimated,
            },
            "embedding_usage": {"tokens": 0},
            "cost": {"actual_cost_usd": actual_usd, "shadow_cost_usd": shadow_usd},
            "latency_ms": latency_ms,
            "trace_id": trace_id,
            "session_id": session_id,
        },
    }


def execute_confirmed_action(
    db: Session,
    action_type: str,
    payload: dict,
    user_id: str = "demo-admin",
    engineer_name: str = "Support Engineer",
) -> dict:
    """Execute a user-approved write action (NEVER delete)."""
    if action_type not in _ALLOWED_ACTIONS:
        raise ValueError(f"Action '{action_type}' is not permitted.")

    if action_type == "create_ticket":
        active_shift = get_or_create_active_shift(db)
        ref = str(payload.get("reference") or f"MAN-{uuid.uuid4().hex[:6].upper()}").strip()
        if db.query(Ticket).filter(Ticket.reference == ref).first():
            ref = f"{ref}-{uuid.uuid4().hex[:4].upper()}"
        tk = Ticket(
            reference=ref,
            date_time_logged=datetime.now().strftime("%m/%d/%y %I:%M %p"),
            priority=str(payload.get("priority") or "3 - MODERATE"),
            item_name=str(payload.get("item_name") or "General"),
            category=str(payload.get("category") or "INCIDENT"),
            status="OPEN",
            summary=str(payload.get("summary") or "New ticket")[:500],
            assigned_user_name=str(payload.get("assigned_user_name") or engineer_name),
            description=str(payload.get("description") or ""),
            source="MANUAL",
            is_historical=False,
            first_seen_shift_id=active_shift.id,
            last_seen_shift_id=active_shift.id,
            created_by_user_id=user_id,
        )
        db.add(tk)
        db.flush()
        index_ticket(db, tk)
        db.commit()
        return {"status": "created", "entity": "ticket", "id": tk.id, "reference": tk.reference}

    if action_type == "update_ticket":
        tk = None
        if payload.get("ticket_id"):
            tk = db.query(Ticket).filter(Ticket.id == int(payload["ticket_id"])).first()
        elif payload.get("reference"):
            tk = db.query(Ticket).filter(Ticket.reference == str(payload["reference"]).strip()).first()
        if not tk:
            raise ValueError("Target ticket not found.")
        for field in ("status", "priority", "summary", "assigned_user_name", "item_name", "cluster_label"):
            if payload.get(field):
                setattr(tk, field, str(payload[field]).upper() if field == "status" else str(payload[field]))
        db.flush()
        index_ticket(db, tk)
        db.commit()
        return {"status": "updated", "entity": "ticket", "id": tk.id, "reference": tk.reference}

    if action_type == "add_investigation_log":
        tk = None
        if payload.get("ticket_id"):
            tk = db.query(Ticket).filter(Ticket.id == int(payload["ticket_id"])).first()
        elif payload.get("reference"):
            tk = db.query(Ticket).filter(Ticket.reference == str(payload["reference"]).strip()).first()
        if not tk:
            raise ValueError("Target ticket not found.")
        active_shift = get_or_create_active_shift(db)
        log_type = str(payload.get("log_type") or "Resolution")
        content = str(payload.get("content") or "").strip()
        if not content:
            raise ValueError("Investigation log content cannot be empty.")
        lg = InvestigationLog(
            ticket_id=tk.id,
            shift_id=active_shift.id,
            author=engineer_name,
            log_type=log_type,
            content=content,
            created_by_user_id=user_id,
        )
        db.add(lg)
        if log_type.lower() == "resolution":
            tk.closing_comments = content
        db.flush()
        db.refresh(tk)
        index_ticket(db, tk)
        db.commit()
        return {"status": "created", "entity": "investigation_log", "ticket_id": tk.id, "reference": tk.reference}

    if action_type == "create_event":
        ev_date = date.fromisoformat(str(payload.get("event_date") or date.today().isoformat()))
        ev = MajorEvent(
            title=str(payload.get("title") or "Major Event")[:240],
            event_type=str(payload.get("event_type") or "Update"),
            affected_item=str(payload.get("affected_item") or ""),
            severity=str(payload.get("severity") or "MEDIUM").upper(),
            status=str(payload.get("status") or "ACTIVE").upper(),
            event_date=ev_date,
            description=str(payload.get("description") or ""),
            created_by=engineer_name,
            created_by_user_id=user_id,
        )
        db.add(ev)
        db.flush()
        index_major_event(db, ev)
        db.commit()
        return {"status": "created", "entity": "major_event", "id": ev.id, "title": ev.title}

    if action_type == "update_event":
        ev = None
        if payload.get("event_id"):
            ev = db.query(MajorEvent).filter(MajorEvent.id == int(payload["event_id"])).first()
        elif payload.get("title"):
            ev = db.query(MajorEvent).filter(MajorEvent.title.ilike(f"%{payload['title']}%")).first()
        if not ev:
            raise ValueError("Target event not found.")
        for field in ("status", "severity", "description", "affected_item"):
            if payload.get(field):
                setattr(ev, field, str(payload[field]).upper() if field in {"status", "severity"} else str(payload[field]))
        if payload.get("event_date"):
            ev.event_date = date.fromisoformat(str(payload["event_date"]))
        db.flush()
        index_major_event(db, ev)
        db.commit()
        return {"status": "updated", "entity": "major_event", "id": ev.id, "title": ev.title}

    raise ValueError(f"Unsupported action '{action_type}'")
