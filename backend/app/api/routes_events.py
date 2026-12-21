from datetime import date, datetime
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session, selectinload

from app.ai.indexer import index_major_event
from app.db.database import get_db
from app.db.models import MajorEvent, ShiftTask
from app.schemas import (
    MajorEventCreate,
    MajorEventOut,
    MajorEventUpdate,
    ShiftTaskCreate,
    ShiftTaskOut,
    ShiftTaskToggle,
    ShiftTaskUpdate,
)

from app.security import require_roles

router = APIRouter(
    prefix="/api/events",
    tags=["events_and_tasks"],
    dependencies=[Depends(require_roles("engineer", "admin"))],
)


@router.get("", response_model=list[MajorEventOut])
def list_major_events(db: Session = Depends(get_db)):
    return (
        db.query(MajorEvent)
        .options(selectinload(MajorEvent.tasks))
        .order_by(MajorEvent.event_date.desc(), MajorEvent.id.desc())
        .all()
    )


@router.post("", response_model=MajorEventOut)
def create_major_event(payload: MajorEventCreate, db: Session = Depends(get_db)):
    event = MajorEvent(
        title=payload.title.strip(),
        event_type=payload.event_type,
        affected_item=payload.affected_item.strip(),
        severity=payload.severity,
        status=payload.status,
        event_date=payload.event_date,
        description=payload.description.strip(),
        created_by=payload.created_by,
    )
    db.add(event)
    db.flush()
    db.refresh(event)
    index_major_event(db, event)
    db.commit()
    db.refresh(event)
    return event


# NOTE: /tasks routes must be declared BEFORE /{event_id} so "tasks" is not parsed as an integer event_id.
@router.get("/tasks", response_model=list[ShiftTaskOut])
def list_tasks(
    due_date: date | None = None,
    pending_only: bool = False,
    db: Session = Depends(get_db),
):
    q = db.query(ShiftTask)
    if due_date is not None:
        q = q.filter(ShiftTask.due_date == due_date)
    if pending_only:
        q = q.filter(ShiftTask.is_completed.is_(False))
    return q.order_by(ShiftTask.is_completed.asc(), ShiftTask.due_date.asc(), ShiftTask.id.desc()).all()


@router.post("/tasks", response_model=ShiftTaskOut)
def create_task(payload: ShiftTaskCreate, db: Session = Depends(get_db)):
    task = ShiftTask(
        title=payload.title.strip(),
        description=payload.description.strip(),
        due_date=payload.due_date,
        shift_scope=payload.shift_scope,
        assigned_to=payload.assigned_to.strip(),
        major_event_id=payload.major_event_id,
    )
    db.add(task)
    db.flush()
    if payload.major_event_id:
        event = db.query(MajorEvent).filter(MajorEvent.id == payload.major_event_id).first()
        if event:
            db.refresh(event)
            index_major_event(db, event)
    db.commit()
    db.refresh(task)
    return task


@router.patch("/tasks/{task_id}", response_model=ShiftTaskOut)
def toggle_task(task_id: int, payload: ShiftTaskToggle, db: Session = Depends(get_db)):
    task = db.query(ShiftTask).filter(ShiftTask.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    task.is_completed = payload.is_completed
    task.completed_at = datetime.utcnow() if payload.is_completed else None
    db.commit()
    db.refresh(task)
    return task


@router.patch("/tasks/{task_id}/edit", response_model=ShiftTaskOut)
def update_task(task_id: int, payload: ShiftTaskUpdate, db: Session = Depends(get_db)):
    task = db.query(ShiftTask).filter(ShiftTask.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    if payload.title is not None:
        task.title = payload.title.strip()
    if payload.description is not None:
        task.description = payload.description.strip()
    if payload.due_date is not None:
        task.due_date = payload.due_date
    if payload.shift_scope is not None:
        task.shift_scope = payload.shift_scope
    if payload.assigned_to is not None:
        task.assigned_to = payload.assigned_to.strip()
    if payload.major_event_id is not None:
        task.major_event_id = payload.major_event_id
    db.flush()
    if task.major_event_id:
        event = db.query(MajorEvent).filter(MajorEvent.id == task.major_event_id).first()
        if event:
            db.refresh(event)
            index_major_event(db, event)
    db.commit()
    db.refresh(task)
    return task


@router.delete("/tasks/{task_id}")
def delete_task(task_id: int, db: Session = Depends(get_db)):
    task = db.query(ShiftTask).filter(ShiftTask.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    db.delete(task)
    db.commit()
    return {"deleted": True}


@router.get("/{event_id}", response_model=MajorEventOut)
def get_major_event(event_id: int, db: Session = Depends(get_db)):
    event = db.query(MajorEvent).filter(MajorEvent.id == event_id).first()
    if not event:
        raise HTTPException(status_code=404, detail="Major event not found")
    return event


@router.patch("/{event_id}", response_model=MajorEventOut)
def update_major_event(event_id: int, payload: MajorEventUpdate, db: Session = Depends(get_db)):
    event = db.query(MajorEvent).filter(MajorEvent.id == event_id).first()
    if not event:
        raise HTTPException(status_code=404, detail="Major event not found")
    if payload.title is not None:
        event.title = payload.title.strip()
    if payload.event_type is not None:
        event.event_type = payload.event_type
    if payload.affected_item is not None:
        event.affected_item = payload.affected_item.strip()
    if payload.severity is not None:
        event.severity = payload.severity
    if payload.status is not None:
        event.status = payload.status
    if payload.event_date is not None:
        event.event_date = payload.event_date
    if payload.description is not None:
        event.description = payload.description.strip()
    db.flush()
    db.refresh(event)
    index_major_event(db, event)
    db.commit()
    db.refresh(event)
    return event


@router.delete("/{event_id}", dependencies=[Depends(require_roles("admin"))])
def delete_major_event(event_id: int, db: Session = Depends(get_db)):
    event = db.query(MajorEvent).filter(MajorEvent.id == event_id).first()
    if not event:
        raise HTTPException(status_code=404, detail="Major event not found")
    db.delete(event)
    db.commit()
    return {"deleted": True}
