from datetime import datetime
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session, selectinload

from app.ai.copilot import run_ticket_copilot, run_ticket_copilot_chat
from app.ai.guardrails import GuardrailViolationError
from app.ai.indexer import index_ticket, index_tickets_batch, is_service_or_task, strip_html
from app.ai.retriever import HybridRetriever
from app.api.routes_shifts import get_or_create_active_shift
from app.db.database import get_db
from app.db.models import HandoverEntry, InvestigationLog, ShiftSession, Ticket, TicketImportHistory, VectorChunk
from app.schemas import (
    InvestigationLogCreate,
    InvestigationLogOut,
    InvestigationLogUpdate,
    TicketCloseMissingRequest,
    TicketContextResponse,
    TicketCreateManual,
    TicketImportResult,
    TicketOut,
    TicketUpdate,
)
from app.services.ifs_importer import IFSImportValidationError, parse_ifs_file

from app.security import CurrentUser, rate_limit_dependency, require_roles

router = APIRouter(
    prefix="/api/tickets",
    tags=["tickets"],
    dependencies=[Depends(require_roles("engineer", "admin"))],
)
# Note: Ticket routes stay thin — orchestration is delegated to copilot.py, indexer.py, and vector_store.py.


@router.post(
    "/import",
    response_model=TicketImportResult,
    dependencies=[Depends(rate_limit_dependency("import"))],
)
async def import_ifs_tickets(
    file: UploadFile = File(...),
    import_mode: str = Form(default="SHIFT_START"),  # SHIFT_START | HANDOVER_REFRESH | HISTORICAL_DUMP
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(require_roles("engineer", "admin")),
):
    if import_mode not in {"SHIFT_START", "HANDOVER_REFRESH", "HISTORICAL_DUMP"}:
        raise HTTPException(status_code=400, detail="Invalid import_mode")

    raw_bytes = await file.read()
    try:
        parsed_rows = parse_ifs_file(file.filename or "upload.csv", raw_bytes)
    except IFSImportValidationError as exc:
        raise HTTPException(
            status_code=422,
            detail={"message": exc.message, "missing_columns": exc.missing_columns},
        ) from exc

    active_shift = get_or_create_active_shift(db) if import_mode != "HISTORICAL_DUMP" else None
    is_historical = import_mode == "HISTORICAL_DUMP"

    # Safety mechanism: prevent accidentally importing a bulk historical dump into active shift queue
    if not is_historical and len(parsed_rows) > 30:
        closed_in_file = sum(1 for r in parsed_rows if r.status == "CLOSED")
        if closed_in_file / len(parsed_rows) > 0.7:
            raise HTTPException(
                status_code=422,
                detail={
                    "message": (
                        f"Safety check blocked import: {closed_in_file} of {len(parsed_rows)} rows are CLOSED. "
                        "This looks like a historical dump. Please import it under Knowledge & SOPs → Import Historical Dump."
                    ),
                    "missing_columns": [],
                },
            )

    all_refs = [r.reference for r in parsed_rows]
    existing_by_ref = {
        t.reference: t
        for t in db.query(Ticket).options(selectinload(Ticket.logs)).filter(Ticket.reference.in_(all_refs)).all()
    }

    imported_refs: set[str] = set()
    created_count = 0
    updated_count = 0
    touched_tickets: list[Ticket] = []

    for row in parsed_rows:
        imported_refs.add(row.reference)
        existing = existing_by_ref.get(row.reference)
        if existing:
            # Update all imported ticket fields from the latest IFS export
            existing.date_time_logged = row.date_time_logged or existing.date_time_logged
            existing.priority = row.priority or existing.priority
            existing.affected_name = row.affected_name or existing.affected_name
            existing.item_name = row.item_name or existing.item_name
            existing.category = row.category or existing.category
            existing.status = row.status or existing.status
            existing.summary = row.summary or existing.summary
            existing.svd_assigned_name = row.svd_assigned_name or existing.svd_assigned_name
            existing.assigned_user_name = row.assigned_user_name or existing.assigned_user_name
            existing.time_at_location = row.time_at_location or existing.time_at_location
            if row.description:
                existing.description = row.description
            if not is_historical:
                existing.is_historical = False
                existing.missing_from_latest_import = False
                if active_shift:
                    existing.last_seen_shift_id = active_shift.id
                if existing.status == "CLOSED" and active_shift and not existing.closed_in_shift_id:
                    existing.closed_in_shift_id = active_shift.id
            updated_count += 1
            touched_tickets.append(existing)
        else:
            ticket = Ticket(
                reference=row.reference,
                date_time_logged=row.date_time_logged,
                priority=row.priority,
                affected_name=row.affected_name,
                item_name=row.item_name,
                category=row.category,
                status=row.status,
                summary=row.summary,
                svd_assigned_name=row.svd_assigned_name,
                assigned_user_name=row.assigned_user_name,
                time_at_location=row.time_at_location,
                description=row.description,
                source="HISTORICAL_DUMP" if is_historical else "IFS_IMPORT",
                is_historical=is_historical,
                first_seen_shift_id=active_shift.id if active_shift else None,
                last_seen_shift_id=active_shift.id if active_shift else None,
            )
            db.add(ticket)
            db.flush()
            created_count += 1
            touched_tickets.append(ticket)

    missing_tickets: list[Ticket] = []
    if import_mode in {"SHIFT_START", "HANDOVER_REFRESH"}:
        # Check currently active OPEN tickets AND any OPEN tickets from the immediately preceding shift
        prev_shift = (
            db.query(ShiftSession)
            .filter(ShiftSession.id != active_shift.id)
            .order_by(ShiftSession.started_at.desc())
            .first()
            if active_shift
            else None
        )
        open_candidates = (
            db.query(Ticket)
            .filter(
                (Ticket.status == "OPEN")
                & (
                    (Ticket.is_historical.is_(False))
                    | (
                        (Ticket.last_seen_shift_id == prev_shift.id)
                        if prev_shift
                        else False
                    )
                )
            )
            .all()
        )
        for open_t in open_candidates:
            if open_t.reference not in imported_refs:
                open_t.is_historical = False
                open_t.missing_from_latest_import = True
                missing_tickets.append(open_t)

    db.flush()
    seen_ids: set[int] = set()
    unique_touched: list[Ticket] = []
    for t in touched_tickets:
        if t.id not in seen_ids:
            seen_ids.add(t.id)
            unique_touched.append(t)
    index_tickets_batch(db, unique_touched)

    history = TicketImportHistory(
        filename=file.filename or "upload.csv",
        import_mode=import_mode,
        shift_id=active_shift.id if active_shift else None,
        total_rows=len(parsed_rows),
        created_count=created_count,
        updated_count=updated_count,
        missing_flagged_count=len(missing_tickets),
    )
    db.add(history)
    db.commit()

    return TicketImportResult(
        import_id=history.id,
        filename=history.filename,
        import_mode=import_mode,
        total_rows=len(parsed_rows),
        created_count=created_count,
        updated_count=updated_count,
        missing_flagged_count=len(missing_tickets),
        missing_tickets=[TicketOut.model_validate(m) for m in missing_tickets],
    )


class ParsedImportRowIn(BaseModel):
    reference: str
    date_time_logged: str = ""
    priority: str = "3 - MODERATE"
    affected_name: str = ""
    item_name: str = ""
    category: str = "INCIDENT"
    status: str = "OPEN"
    summary: str = ""
    svd_assigned_name: str = ""
    assigned_user_name: str = ""
    time_at_location: str = ""
    description: str = ""


class BatchImportRequest(BaseModel):
    filename: str = "upload.csv"
    import_mode: str = Field(default="HISTORICAL_DUMP", pattern="^(SHIFT_START|HANDOVER_REFRESH|HISTORICAL_DUMP)$")
    rows: list[ParsedImportRowIn]
    record_history: bool = False
    total_rows_overall: int = 0


@router.post(
    "/import/parse",
    dependencies=[Depends(rate_limit_dependency("import"))],
)
async def parse_ifs_upload(
    file: UploadFile = File(...),
    import_mode: str = Form(default="HISTORICAL_DUMP"),
):
    raw_bytes = await file.read()
    try:
        parsed_rows = parse_ifs_file(file.filename or "upload.csv", raw_bytes)
    except IFSImportValidationError as exc:
        raise HTTPException(
            status_code=422,
            detail={"message": exc.message, "missing_columns": exc.missing_columns},
        ) from exc

    if import_mode != "HISTORICAL_DUMP" and len(parsed_rows) > 30:
        closed_in_file = sum(1 for r in parsed_rows if r.status == "CLOSED")
        if closed_in_file / len(parsed_rows) > 0.7:
            raise HTTPException(
                status_code=422,
                detail={
                    "message": (
                        f"Safety check blocked import: {closed_in_file} of {len(parsed_rows)} rows are CLOSED. "
                        "This looks like a historical dump. Please import it under Knowledge Import."
                    ),
                    "missing_columns": [],
                },
            )

    return {
        "filename": file.filename or "upload.csv",
        "total_rows": len(parsed_rows),
        "rows": [
            {
                "reference": r.reference,
                "date_time_logged": r.date_time_logged,
                "priority": r.priority,
                "affected_name": r.affected_name,
                "item_name": r.item_name,
                "category": r.category,
                "status": r.status,
                "summary": r.summary,
                "svd_assigned_name": r.svd_assigned_name,
                "assigned_user_name": r.assigned_user_name,
                "time_at_location": r.time_at_location,
                "description": r.description,
            }
            for r in parsed_rows
        ],
    }


@router.post("/import/batch")
def import_ifs_batch(
    payload: BatchImportRequest,
    db: Session = Depends(get_db),
):
    is_historical = payload.import_mode == "HISTORICAL_DUMP"
    active_shift = get_or_create_active_shift(db) if not is_historical else None

    all_refs = [r.reference.strip() for r in payload.rows if r.reference.strip()]
    existing_by_ref = {
        t.reference: t
        for t in db.query(Ticket).options(selectinload(Ticket.logs)).filter(Ticket.reference.in_(all_refs)).all()
    }

    created_count = 0
    updated_count = 0
    touched: list[Ticket] = []

    for row in payload.rows:
        ref = row.reference.strip()
        if not ref:
            continue
        existing = existing_by_ref.get(ref)
        if existing:
            existing.date_time_logged = row.date_time_logged or existing.date_time_logged
            existing.priority = row.priority or existing.priority
            existing.affected_name = row.affected_name or existing.affected_name
            existing.item_name = row.item_name or existing.item_name
            existing.category = row.category or existing.category
            existing.status = row.status or existing.status
            existing.summary = row.summary or existing.summary
            existing.svd_assigned_name = row.svd_assigned_name or existing.svd_assigned_name
            existing.assigned_user_name = row.assigned_user_name or existing.assigned_user_name
            existing.time_at_location = row.time_at_location or existing.time_at_location
            if row.description:
                existing.description = row.description
            if not is_historical:
                existing.is_historical = False
                existing.missing_from_latest_import = False
                if active_shift:
                    existing.last_seen_shift_id = active_shift.id
            updated_count += 1
            touched.append(existing)
        else:
            tk = Ticket(
                reference=ref,
                date_time_logged=row.date_time_logged,
                priority=row.priority or "3 - MODERATE",
                affected_name=row.affected_name,
                item_name=row.item_name,
                category=row.category or "INCIDENT",
                status=(row.status or "OPEN").upper(),
                summary=row.summary,
                svd_assigned_name=row.svd_assigned_name,
                assigned_user_name=row.assigned_user_name,
                time_at_location=row.time_at_location,
                description=row.description,
                source="HISTORICAL_DUMP" if is_historical else "IFS_IMPORT",
                is_historical=is_historical,
                first_seen_shift_id=active_shift.id if active_shift else None,
                last_seen_shift_id=active_shift.id if active_shift else None,
            )
            db.add(tk)
            existing_by_ref[ref] = tk
            created_count += 1
            touched.append(tk)

    db.flush()
    seen_ids: set[int] = set()
    unique_touched: list[Ticket] = []
    for t in touched:
        if t.id not in seen_ids:
            seen_ids.add(t.id)
            unique_touched.append(t)

    indexed_count = index_tickets_batch(db, unique_touched)
    if payload.record_history:
        db.add(
            TicketImportHistory(
                filename=payload.filename,
                import_mode=payload.import_mode,
                shift_id=active_shift.id if active_shift else None,
                total_rows=payload.total_rows_overall or len(payload.rows),
                created_count=created_count,
                updated_count=updated_count,
                missing_flagged_count=0,
            )
        )
    db.commit()
    return {
        "created_count": created_count,
        "updated_count": updated_count,
        "indexed_count": indexed_count,
    }


@router.get("", response_model=list[TicketOut])
def list_tickets(
    status: str | None = None,
    is_historical: bool | None = None,
    missing_only: bool = False,
    q: str | None = Query(default=None, max_length=300),
    db: Session = Depends(get_db),
):
    query = db.query(Ticket).options(selectinload(Ticket.logs))
    if status:
        query = query.filter(Ticket.status == status.upper())
    if is_historical is not None:
        query = query.filter(Ticket.is_historical.is_(is_historical))
    if missing_only:
        query = query.filter(Ticket.missing_from_latest_import.is_(True))
    if q:
        like = f"%{q.strip()}%"
        query = query.filter(
            (Ticket.reference.ilike(like))
            | (Ticket.summary.ilike(like))
            | (Ticket.item_name.ilike(like))
            | (Ticket.assigned_user_name.ilike(like))
        )
    return query.order_by(Ticket.updated_at.desc(), Ticket.id.desc()).limit(1000).all()


@router.get("/paged")
def list_tickets_paged(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=15, ge=1, le=100),
    status: str | None = None,
    ticket_type: str | None = None,  # INCIDENT | SERVICE_TASK
    item_name: str | None = None,
    source: str | None = None,
    q: str | None = Query(default=None, max_length=300),
    db: Session = Depends(get_db),
):
    query = db.query(Ticket)
    if status and status.upper() != "ALL":
        query = query.filter(Ticket.status == status.upper())
    if ticket_type == "SERVICE_TASK":
        query = query.filter(
            (Ticket.reference.ilike("T%")) | (Ticket.reference.ilike("S%"))
        )
    elif ticket_type == "INCIDENT":
        query = query.filter(
            ~(Ticket.reference.ilike("T%")) & ~(Ticket.reference.ilike("S%"))
        )
    if item_name and item_name != "ALL":
        query = query.filter(Ticket.item_name == item_name)
    if source and source != "ALL":
        query = query.filter(Ticket.source == source)
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.filter(
            (Ticket.reference.ilike(like))
            | (Ticket.summary.ilike(like))
            | (Ticket.item_name.ilike(like))
            | (Ticket.assigned_user_name.ilike(like))
            | (Ticket.description.ilike(like))
        )

    total = query.count()
    total_pages = max(1, (total + page_size - 1) // page_size)
    offset = (page - 1) * page_size
    items = (
        query.options(selectinload(Ticket.logs))
        .order_by(Ticket.updated_at.desc(), Ticket.id.desc())
        .offset(offset)
        .limit(page_size)
        .all()
    )
    distinct_items = [
        r[0]
        for r in db.query(Ticket.item_name)
        .filter(Ticket.item_name != "")
        .distinct()
        .order_by(Ticket.item_name.asc())
        .all()
    ]
    return {
        "items": [TicketOut.model_validate(t) for t in items],
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": total_pages,
        "available_items": distinct_items,
    }


@router.delete("/shift-active", dependencies=[Depends(require_roles("admin"))])
def clear_shift_active_tickets(db: Session = Depends(get_db)):
    """
    Safely clear Home shift view:
    - Hard-delete ONLY untouched OPEN tickets with 0 investigation logs and 0 handover entries.
    - Preserve (archive to is_historical=True) any ticket that is CLOSED, has investigation logs,
      or has prior HandoverEntry records so no shift history or HO data is ever lost.
    """
    active_tickets = db.query(Ticket).filter(Ticket.is_historical.is_(False)).all()
    to_delete_ids: list[int] = []
    archived_count = 0

    for t in active_tickets:
        has_logs = db.query(InvestigationLog.id).filter(InvestigationLog.ticket_id == t.id).first() is not None
        has_ho = db.query(HandoverEntry.id).filter(HandoverEntry.ticket_id == t.id).first() is not None
        is_closed = t.status.upper() in {"CLOSED", "RESOLVED"} or bool(t.closing_comments)

        if has_logs or has_ho or is_closed:
            t.is_historical = True
            t.missing_from_latest_import = False
            archived_count += 1
        else:
            to_delete_ids.append(t.id)

    deleted_count = 0
    if to_delete_ids:
        db.query(VectorChunk).filter(
            VectorChunk.doc_type == "ticket", VectorChunk.source_id.in_(to_delete_ids)
        ).delete(synchronize_session=False)
        deleted_count = (
            db.query(Ticket)
            .filter(Ticket.id.in_(to_delete_ids))
            .delete(synchronize_session=False)
        )

    db.commit()
    return {"deleted_tickets": deleted_count, "archived_tickets": archived_count}


@router.delete("/all", dependencies=[Depends(require_roles("admin"))])
def clear_all_tickets(db: Session = Depends(get_db)):
    """Admin/demo utility: remove all tickets, investigation logs, import history, and ticket vectors."""
    db.query(VectorChunk).filter(VectorChunk.doc_type == "ticket").delete()
    db.query(InvestigationLog).delete()
    db.query(TicketImportHistory).delete()
    deleted_count = db.query(Ticket).delete()
    db.commit()
    return {"deleted_tickets": deleted_count}


@router.post("", response_model=TicketOut)
def create_manual_ticket(payload: TicketCreateManual, db: Session = Depends(get_db)):
    existing = db.query(Ticket).filter(Ticket.reference == payload.reference.strip()).first()
    if existing:
        raise HTTPException(status_code=409, detail=f"Ticket {payload.reference} already exists.")

    active_shift = get_or_create_active_shift(db)
    ticket = Ticket(
        reference=payload.reference.strip(),
        date_time_logged=datetime.now().strftime("%m/%d/%y %I:%M %p"),
        priority=payload.priority,
        affected_name=payload.affected_name,
        item_name=payload.item_name,
        category=payload.category,
        status=payload.status.upper(),
        summary=payload.summary,
        svd_assigned_name=payload.svd_assigned_name,
        assigned_user_name=payload.assigned_user_name,
        description=payload.description,
        source="MANUAL",
        is_historical=False,
        first_seen_shift_id=active_shift.id,
        last_seen_shift_id=active_shift.id,
    )
    db.add(ticket)
    db.flush()
    index_ticket(db, ticket)
    db.commit()
    db.refresh(ticket)
    return ticket


@router.get("/by-ref/{reference}", response_model=TicketOut)
def get_ticket_by_ref(reference: str, db: Session = Depends(get_db)):
    ticket = db.query(Ticket).options(selectinload(Ticket.logs)).filter(Ticket.reference == reference.strip()).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")
    return ticket


@router.get("/{ticket_id}", response_model=TicketOut)
def get_ticket(ticket_id: int, db: Session = Depends(get_db)):
    ticket = db.query(Ticket).options(selectinload(Ticket.logs)).filter(Ticket.id == ticket_id).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")
    return ticket


@router.patch("/{ticket_id}", response_model=TicketOut)
def update_ticket(ticket_id: int, payload: TicketUpdate, db: Session = Depends(get_db)):
    ticket = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")

    if payload.priority is not None:
        ticket.priority = payload.priority
    if payload.item_name is not None:
        ticket.item_name = payload.item_name
    if payload.category is not None:
        ticket.category = payload.category
    if payload.status is not None:
        new_status = payload.status.upper()
        if new_status == "CLOSED" and ticket.status != "CLOSED":
            active_shift = get_or_create_active_shift(db)
            ticket.closed_in_shift_id = active_shift.id
        ticket.status = new_status
    if payload.summary is not None:
        ticket.summary = payload.summary
    if payload.assigned_user_name is not None:
        ticket.assigned_user_name = payload.assigned_user_name
    if payload.description is not None:
        ticket.description = payload.description
    if payload.cluster_label is not None:
        ticket.cluster_label = payload.cluster_label or None

    db.flush()
    db.refresh(ticket)
    index_ticket(db, ticket)
    db.commit()
    db.refresh(ticket)
    return ticket


@router.post("/{ticket_id}/logs", response_model=InvestigationLogOut)
def add_investigation_log(
    ticket_id: int, payload: InvestigationLogCreate, db: Session = Depends(get_db)
):
    ticket = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")

    active_shift = get_or_create_active_shift(db)
    log = InvestigationLog(
        ticket_id=ticket.id,
        shift_id=active_shift.id,
        author=payload.author,
        log_type=payload.log_type,
        content=payload.content.strip(),
    )
    db.add(log)
    if payload.log_type.lower() == "resolution":
        ticket.closing_comments = payload.content.strip()
    db.flush()
    db.refresh(ticket)
    index_ticket(db, ticket)
    db.commit()
    db.refresh(log)
    return log


@router.patch("/{ticket_id}/logs/{log_id}", response_model=InvestigationLogOut)
def update_investigation_log(
    ticket_id: int, log_id: int, payload: InvestigationLogUpdate, db: Session = Depends(get_db)
):
    log = (
        db.query(InvestigationLog)
        .filter(InvestigationLog.id == log_id, InvestigationLog.ticket_id == ticket_id)
        .first()
    )
    if not log:
        raise HTTPException(status_code=404, detail="Investigation log not found")
    if payload.log_type is not None:
        log.log_type = payload.log_type
    if payload.content is not None:
        log.content = payload.content.strip()
    db.flush()
    ticket = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if ticket:
        db.refresh(ticket)
        index_ticket(db, ticket)
    db.commit()
    db.refresh(log)
    return log


@router.post("/{ticket_id}/resolve-missing", response_model=TicketOut)
def resolve_missing_ticket(
    ticket_id: int, payload: TicketCloseMissingRequest, db: Session = Depends(get_db)
):
    ticket = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")

    active_shift = get_or_create_active_shift(db)
    ticket.closing_comments = payload.closing_comments.strip()
    ticket.status = payload.new_status
    ticket.missing_from_latest_import = False
    if payload.new_status == "CLOSED":
        ticket.closed_in_shift_id = active_shift.id

    log = InvestigationLog(
        ticket_id=ticket.id,
        shift_id=active_shift.id,
        author=payload.author,
        log_type="Closing Comment",
        content=payload.closing_comments.strip(),
    )
    db.add(log)
    db.flush()
    db.refresh(ticket)
    index_ticket(db, ticket)
    db.commit()
    db.refresh(ticket)
    return ticket


@router.get("/{ticket_id}/context", response_model=TicketContextResponse)
def get_ticket_hybrid_context(
    ticket_id: int,
    q: str | None = Query(default=None, max_length=1000),
    mode: str = Query(default="hybrid", pattern="^(hybrid|semantic|keyword)$"),
    db: Session = Depends(get_db),
):
    ticket = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")

    if q and q.strip():
        query_text = q.strip()[:1000]
    elif is_service_or_task(ticket.reference) and ticket.logs:
        logs_text = " ".join(strip_html(lg.content) for lg in ticket.logs)
        query_text = f"{ticket.item_name} {ticket.summary} {logs_text[:600]}"
    else:
        query_text = f"{ticket.item_name} {ticket.category} {ticket.summary} {strip_html(ticket.description)[:500]}"

    from app.config import get_settings

    cfg = get_settings()
    min_ticket_score = cfg.TICKET_CONTEXT_MIN_SCORE
    min_sop_event_score = cfg.SOP_EVENT_CONTEXT_MIN_SCORE
    retriever = HybridRetriever()
    query_vec = None if mode == "keyword" else retriever.embed_query(db, query_text, ticket_id=ticket.id)

    related_events = retriever.search(
        db,
        query=query_text,
        doc_types=["major_event"],
        mode=mode,
        min_dense_override=min_sop_event_score,
        allow_low_score_fallback=False,
        top_k=5,
        query_vector=query_vec,
    )
    related_sops = retriever.search(
        db,
        query=query_text,
        doc_types=["sop"],
        mode=mode,
        min_dense_override=min_sop_event_score,
        allow_low_score_fallback=False,
        top_k=5,
        query_vector=query_vec,
    )
    related_tickets = retriever.search(
        db,
        query=query_text,
        doc_types=["ticket"],
        exclude_doc_type="ticket",
        exclude_source_id=ticket.id,
        mode=mode,
        min_dense_override=min_ticket_score,
        allow_low_score_fallback=False,
        top_k=6,
        query_vector=query_vec,
    )
    db.commit()

    return TicketContextResponse(
        ticket_id=ticket.id,
        related_events=related_events,
        related_sops=related_sops,
        related_tickets=related_tickets,
    )


class CopilotChatTurn(BaseModel):
    role: str = Field(..., pattern="^(user|assistant)$")
    content: str = Field(..., min_length=1, max_length=6000)


class CopilotChatRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=6000)
    chat_history: list[CopilotChatTurn] = Field(default_factory=list)


@router.post(
    "/{ticket_id}/ai-assist",
    dependencies=[Depends(rate_limit_dependency("ai"))],
)
def ticket_ai_assist(
    ticket_id: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(require_roles("engineer", "admin")),
):
    ticket = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")
    req_id = getattr(request.state, "request_id", "")
    return run_ticket_copilot(db, ticket, user_id=current_user.id, request_id=req_id)


@router.post(
    "/{ticket_id}/ai-assist/chat",
    dependencies=[Depends(rate_limit_dependency("ai"))],
)
def ticket_ai_assist_chat(
    ticket_id: int,
    payload: CopilotChatRequest,
    request: Request,
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(require_roles("engineer", "admin")),
):
    ticket = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")
    req_id = getattr(request.state, "request_id", "")
    history = [{"role": t.role, "content": t.content} for t in payload.chat_history]
    try:
        return run_ticket_copilot_chat(
            db,
            ticket,
            question=payload.question,
            chat_history=history,
            user_id=current_user.id,
            request_id=req_id,
        )
    except GuardrailViolationError as exc:
        raise HTTPException(status_code=400, detail={"code": exc.code, "message": exc.message}) from exc
