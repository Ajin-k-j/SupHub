from datetime import date, datetime
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session, selectinload

from app.ai.indexer import is_service_or_task, strip_html
from app.db.database import get_db
from app.db.models import HandoverEntry, InvestigationLog, ShiftSession, Ticket
from app.schemas import (
    HandoverFinalizeRequest,
    HandoverPrepareResponse,
    HandoverRow,
    ShiftSessionCreate,
    ShiftSessionOut,
)

from app.security import require_roles

router = APIRouter(
    prefix="/api/shifts",
    tags=["shifts"],
    dependencies=[Depends(require_roles("engineer", "admin"))],
)


def get_or_create_active_shift(db: Session) -> ShiftSession:
    shift = (
        db.query(ShiftSession)
        .filter(ShiftSession.status == "ACTIVE")
        .order_by(ShiftSession.started_at.desc())
        .first()
    )
    if shift is None:
        shift = ShiftSession(
            shift_code="S1",
            shift_date=date.today(),
            engineer_name="Support Engineer",
            status="ACTIVE",
        )
        db.add(shift)
        db.commit()
        db.refresh(shift)
    return shift


@router.get("/active", response_model=ShiftSessionOut)
def get_active_shift(db: Session = Depends(get_db)):
    return get_or_create_active_shift(db)


@router.get("", response_model=list[ShiftSessionOut])
def list_shifts(db: Session = Depends(get_db)):
    return db.query(ShiftSession).order_by(ShiftSession.shift_date.desc(), ShiftSession.started_at.desc()).limit(200).all()


@router.post("/start", response_model=ShiftSessionOut)
def start_shift(payload: ShiftSessionCreate, db: Session = Depends(get_db)):
    target_date = payload.shift_date or date.today()
    current_active = (
        db.query(ShiftSession)
        .filter(ShiftSession.status == "ACTIVE")
        .order_by(ShiftSession.started_at.desc())
        .first()
    )

    # No-op if already on the requested shift for today
    if current_active and current_active.shift_code == payload.shift_code and current_active.shift_date == target_date:
        current_active.engineer_name = payload.engineer_name
        db.commit()
        db.refresh(current_active)
        return current_active

    for s in db.query(ShiftSession).filter(ShiftSession.status == "ACTIVE").all():
        s.status = "HANDED_OVER"
        if not s.ended_at:
            s.ended_at = datetime.utcnow()

    # Archive previous shift's active tickets so the new shift starts clean on Home
    # while keeping all DB records, logs, and HO entries intact.
    prev_active_tickets = db.query(Ticket).filter(Ticket.is_historical.is_(False)).all()
    for t in prev_active_tickets:
        t.is_historical = True
        t.missing_from_latest_import = False

    # Reuse existing session for (shift_code, target_date) if one already exists today
    existing_today = (
        db.query(ShiftSession)
        .filter(ShiftSession.shift_code == payload.shift_code, ShiftSession.shift_date == target_date)
        .order_by(ShiftSession.started_at.desc())
        .first()
    )
    if existing_today:
        existing_today.status = "ACTIVE"
        existing_today.engineer_name = payload.engineer_name
        db.commit()
        db.refresh(existing_today)
        return existing_today

    new_shift = ShiftSession(
        shift_code=payload.shift_code,
        shift_date=target_date,
        engineer_name=payload.engineer_name,
        status="ACTIVE",
    )
    db.add(new_shift)
    db.commit()
    db.refresh(new_shift)
    return new_shift


@router.get("/{shift_id}/handover/prepare", response_model=HandoverPrepareResponse)
def prepare_handover(shift_id: int, db: Session = Depends(get_db)):
    shift = db.query(ShiftSession).filter(ShiftSession.id == shift_id).first()
    if not shift:
        raise HTTPException(status_code=404, detail="Shift not found")

    existing_entries = (
        db.query(HandoverEntry).filter(HandoverEntry.shift_id == shift.id).all()
    )
    entry_by_ticket = {e.ticket_id: e for e in existing_entries}
    entry_ticket_ids = list(entry_by_ticket.keys())

    if shift.status == "HANDED_OVER" and entry_ticket_ids:
        tickets = (
            db.query(Ticket)
            .options(selectinload(Ticket.logs))
            .filter(Ticket.id.in_(entry_ticket_ids))
            .order_by(Ticket.priority.asc(), Ticket.reference.asc())
            .all()
        )
    else:
        tickets = (
            db.query(Ticket)
            .options(selectinload(Ticket.logs))
            .filter(
                (
                    (Ticket.is_historical.is_(False))
                    & (
                        (Ticket.status == "OPEN")
                        | (Ticket.missing_from_latest_import.is_(True))
                        | (Ticket.first_seen_shift_id == shift.id)
                        | (Ticket.last_seen_shift_id == shift.id)
                        | (Ticket.closed_in_shift_id == shift.id)
                    )
                )
                | (Ticket.id.in_(entry_ticket_ids) if entry_ticket_ids else False)
            )
            .order_by(Ticket.priority.asc(), Ticket.reference.asc())
            .all()
        )

    # Batch-fetch prior HandoverEntry comments for service/task tickets (eliminates N+1 query)
    svc_ids = [t.id for t in tickets if is_service_or_task(t.reference)]
    prev_entry_by_ticket: dict[int, str] = {}
    if svc_ids:
        prev_entries = (
            db.query(HandoverEntry)
            .filter(HandoverEntry.ticket_id.in_(svc_ids), HandoverEntry.shift_id != shift.id)
            .order_by(HandoverEntry.updated_at.desc())
            .all()
        )
        for pe in prev_entries:
            if pe.ticket_id not in prev_entry_by_ticket and pe.comments.strip():
                prev_entry_by_ticket[pe.ticket_id] = pe.comments

    rows: list[HandoverRow] = []
    incident_count = 0
    service_task_count = 0
    closed_in_shift_count = 0
    ho_next_shift_count = 0
    missing_comment_count = 0
    missing_import_count = 0

    for t in tickets:
        svc = is_service_or_task(t.reference)
        if svc:
            service_task_count += 1
        else:
            incident_count += 1

        saved_entry = entry_by_ticket.get(t.id)
        row_status = saved_entry.status if saved_entry else t.status
        row_assignee = (saved_entry.assigned_user_name if saved_entry else t.assigned_user_name) or "Unassigned"
        row_summary = saved_entry.summary if saved_entry else t.summary

        if row_status == "CLOSED":
            closed_in_shift_count += 1
        else:
            ho_next_shift_count += 1

        latest_log = t.logs[0] if t.logs else None
        if saved_entry and saved_entry.comments.strip():
            # If the shift is still active and a newer investigation log was added after the saved draft, prefer the new log
            if (
                shift.status != "HANDED_OVER"
                and latest_log is not None
                and latest_log.created_at > saved_entry.updated_at
            ):
                comments = f"[{latest_log.log_type}] {strip_html(latest_log.content)}"
            else:
                comments = saved_entry.comments
        elif latest_log is not None:
            # Show the latest investigation log with its type for all incidents, service requests, and tasks
            comments = f"[{latest_log.log_type}] {strip_html(latest_log.content)}"
        elif t.closing_comments:
            comments = strip_html(t.closing_comments)
        elif svc:
            comments = prev_entry_by_ticket.get(t.id, "")
        else:
            comments = ""

        has_comments = bool(comments.strip())
        if not has_comments:
            missing_comment_count += 1
        if t.missing_from_latest_import:
            missing_import_count += 1

        rows.append(
            HandoverRow(
                ticket_id=t.id,
                reference=t.reference,
                is_service_task=svc,
                priority=t.priority,
                item_name=t.item_name,
                status=row_status,
                assigned_user_name=row_assignee,
                summary=row_summary,
                shift_comments=comments,
                has_comments=has_comments,
                missing_from_latest_import=t.missing_from_latest_import,
            )
        )

    rows.sort(key=lambda r: (r.is_service_task, r.priority, r.reference))

    return HandoverPrepareResponse(
        shift=ShiftSessionOut.model_validate(shift),
        already_submitted=(shift.status == "HANDED_OVER"),
        rows=rows,
        incident_count=incident_count,
        service_task_count=service_task_count,
        closed_in_shift_count=closed_in_shift_count,
        ho_next_shift_count=ho_next_shift_count,
        missing_comment_count=missing_comment_count,
        missing_import_count=missing_import_count,
    )


def _upsert_handover_entries(db: Session, shift: ShiftSession, payload: HandoverFinalizeRequest) -> None:
    """Upsert one HandoverEntry per (shift, ticket) without writing to InvestigationLog."""
    for row_edit in payload.rows:
        ticket = db.query(Ticket).filter(Ticket.id == row_edit.ticket_id).first()
        if not ticket:
            continue

        new_st = (row_edit.status or ticket.status).upper()
        if new_st == "CLOSED" and ticket.status != "CLOSED":
            ticket.closed_in_shift_id = shift.id
        ticket.status = new_st

        new_assignee = (
            row_edit.assigned_user_name.strip()
            if row_edit.assigned_user_name is not None
            else ticket.assigned_user_name
        )
        new_summary = (
            row_edit.summary.strip()
            if row_edit.summary is not None
            else ticket.summary
        )
        ticket.assigned_user_name = new_assignee
        ticket.summary = new_summary

        entry = (
            db.query(HandoverEntry)
            .filter(HandoverEntry.shift_id == shift.id, HandoverEntry.ticket_id == ticket.id)
            .first()
        )
        if entry:
            entry.status = new_st
            entry.assigned_user_name = new_assignee
            entry.summary = new_summary
            entry.comments = row_edit.shift_comments.strip()
        else:
            db.add(
                HandoverEntry(
                    shift_id=shift.id,
                    ticket_id=ticket.id,
                    status=new_st,
                    assigned_user_name=new_assignee,
                    summary=new_summary,
                    comments=row_edit.shift_comments.strip(),
                )
            )


@router.post("/{shift_id}/handover/finalize", response_model=ShiftSessionOut)
def finalize_handover(
    shift_id: int, payload: HandoverFinalizeRequest, db: Session = Depends(get_db)
):
    shift = db.query(ShiftSession).filter(ShiftSession.id == shift_id).first()
    if not shift:
        raise HTTPException(status_code=404, detail="Shift not found")

    missing_rows = [r.ticket_id for r in payload.rows if not r.shift_comments.strip()]
    if missing_rows:
        raise HTTPException(
            status_code=422,
            detail=f"Shift comments are mandatory for all tickets ({len(missing_rows)} ticket(s) missing comments).",
        )

    _upsert_handover_entries(db, shift, payload)
    shift.handover_notes = payload.handover_notes
    shift.status = "HANDED_OVER"
    if not shift.ended_at:
        shift.ended_at = datetime.utcnow()
    db.commit()
    db.refresh(shift)
    return shift


@router.post("/{shift_id}/handover/draft", response_model=ShiftSessionOut)
def save_handover_draft(
    shift_id: int, payload: HandoverFinalizeRequest, db: Session = Depends(get_db)
):
    """Save handover draft comments and ticket edits without ending the active shift."""
    shift = db.query(ShiftSession).filter(ShiftSession.id == shift_id).first()
    if not shift:
        raise HTTPException(status_code=404, detail="Shift not found")

    _upsert_handover_entries(db, shift, payload)
    shift.handover_notes = payload.handover_notes
    db.commit()
    db.refresh(shift)
    return shift
