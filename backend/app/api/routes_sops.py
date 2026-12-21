import json
from collections import defaultdict
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session, load_only, selectinload

from app.ai.indexer import build_cluster_summaries, cluster_tickets_by_domain, index_sop, is_service_or_task, strip_html
from app.ai.llm_client import get_llm
from app.db.database import get_db
from app.db.models import SOPDoc, Ticket, TicketCategory
from app.schemas import (
    CategorizeRequest,
    CategoryCreateRequest,
    ClusterRenameRequest,
    ClusterSummary,
    SOPDocCreate,
    SOPDocOut,
    SOPDocUpdate,
    TicketClusterAssignRequest,
    TicketOut,
)

from app.security import rate_limit_dependency, require_roles

router = APIRouter(
    prefix="/api/sops",
    tags=["sops"],
    dependencies=[Depends(require_roles("engineer", "admin"))],
)


@router.post("/cluster", response_model=list[ClusterSummary])
def run_semantic_clustering(
    payload: CategorizeRequest | None = None,
    db: Session = Depends(get_db),
):
    cfg = payload or CategorizeRequest()
    raw = cluster_tickets_by_domain(
        db,
        mode=cfg.mode,
        similarity_threshold=cfg.similarity_threshold,
        semantic_weight=cfg.semantic_weight,
        keyword_weight=cfg.keyword_weight,
        min_cluster_size=cfg.min_cluster_size,
    )
    return [ClusterSummary(**c) for c in raw]


@router.get("/stats")
def get_knowledge_stats(db: Session = Depends(get_db)):
    all_tickets = (
        db.query(Ticket)
        .options(load_only(Ticket.id, Ticket.reference, Ticket.status, Ticket.cluster_label))
        .all()
    )
    closed_all = [t for t in all_tickets if t.status.upper() in {"CLOSED", "RESOLVED"}]
    closed_incidents = [t for t in closed_all if not is_service_or_task(t.reference)]
    uncategorized_closed = [t for t in closed_incidents if not t.cluster_label]
    return {
        "total_tickets": len(all_tickets),
        "closed_tickets": len(closed_all),
        "closed_incidents": len(closed_incidents),
        "uncategorized_closed_incidents": len(uncategorized_closed),
        "open_tickets": sum(1 for t in all_tickets if t.status.upper() == "OPEN"),
    }


@router.get("/uncategorized", response_model=list[TicketOut])
def get_uncategorized_closed_incidents(db: Session = Depends(get_db)):
    tickets = (
        db.query(Ticket)
        .options(selectinload(Ticket.logs))
        .filter(Ticket.cluster_label.is_(None))
        .order_by(Ticket.id.desc())
        .all()
    )
    return [
        t
        for t in tickets
        if not is_service_or_task(t.reference) and t.status.upper() in {"CLOSED", "RESOLVED"}
    ]


@router.get("/clusters", response_model=list[ClusterSummary])
def get_clusters(db: Session = Depends(get_db)):
    return [ClusterSummary(**c) for c in build_cluster_summaries(db)]


@router.get("/categories/{category_id}", response_model=ClusterSummary)
def get_category_by_id(category_id: int, db: Session = Depends(get_db)):
    cat = db.query(TicketCategory).filter(TicketCategory.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")
    matches = [c for c in build_cluster_summaries(db) if c["id"] == category_id]
    if not matches:
        raise HTTPException(status_code=404, detail="Category not found")
    return ClusterSummary(**matches[0])


@router.get("/categories/{category_id}/tickets", response_model=list[TicketOut])
def get_category_tickets_by_id(category_id: int, db: Session = Depends(get_db)):
    cat = db.query(TicketCategory).filter(TicketCategory.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")
    return (
        db.query(Ticket)
        .options(selectinload(Ticket.logs))
        .filter(Ticket.cluster_label == cat.name)
        .order_by(Ticket.id.desc())
        .all()
    )


@router.post("/categories", response_model=ClusterSummary)
def create_category(payload: CategoryCreateRequest, db: Session = Depends(get_db)):
    name = payload.name.strip()
    existing = db.query(TicketCategory).filter(TicketCategory.name == name).first()
    if existing:
        raise HTTPException(status_code=409, detail="Category already exists")
    cat = TicketCategory(name=name, is_locked=payload.is_locked, is_approved=payload.is_locked)
    db.add(cat)
    db.commit()
    summaries = [c for c in build_cluster_summaries(db) if c["cluster_label"] == name]
    return ClusterSummary(**summaries[0])


@router.patch("/categories/approve", dependencies=[Depends(require_roles("admin"))])
def approve_category(cluster_label: str, db: Session = Depends(get_db)):
    cat = db.query(TicketCategory).filter(TicketCategory.name == cluster_label).first()
    if not cat:
        cat = TicketCategory(name=cluster_label, is_locked=True, is_approved=True, approved_by="Lead/Admin")
        db.add(cat)
    else:
        cat.is_locked = True
        cat.is_approved = True
        cat.approved_by = "Lead/Admin"
    tickets = db.query(Ticket).filter(Ticket.cluster_label == cluster_label).all()
    for t in tickets:
        t.category_pending_approval = False
    db.commit()
    return {"cluster_label": cluster_label, "is_locked": True, "is_approved": True}


@router.delete("/categories", dependencies=[Depends(require_roles("admin"))])
def delete_category(cluster_label: str, db: Session = Depends(get_db)):
    tickets = db.query(Ticket).filter(Ticket.cluster_label == cluster_label).all()
    for t in tickets:
        t.cluster_label = None
        t.category_pending_approval = False
    sops = db.query(SOPDoc).filter(SOPDoc.cluster_label == cluster_label).all()
    for s in sops:
        s.cluster_label = None
    db.query(TicketCategory).filter(TicketCategory.name == cluster_label).delete()
    db.commit()
    return {"deleted": True, "unlinked_tickets": len(tickets)}


@router.patch("/tickets/{ticket_id}/approve-category", response_model=TicketOut)
def approve_ticket_in_category(ticket_id: int, db: Session = Depends(get_db)):
    ticket = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")
    ticket.category_pending_approval = False
    db.commit()
    db.refresh(ticket)
    return ticket


@router.get("/clusters/tickets", response_model=list[TicketOut])
def get_cluster_tickets(cluster_label: str, db: Session = Depends(get_db)):
    return (
        db.query(Ticket)
        .options(selectinload(Ticket.logs))
        .filter(Ticket.cluster_label == cluster_label)
        .order_by(Ticket.id.desc())
        .all()
    )


@router.patch("/clusters/rename")
def rename_cluster(payload: ClusterRenameRequest, db: Session = Depends(get_db)):
    new_lbl = payload.new_label.strip()
    cat = db.query(TicketCategory).filter(TicketCategory.name == payload.old_label).first()
    if cat:
        cat.name = new_lbl
    tickets = db.query(Ticket).filter(Ticket.cluster_label == payload.old_label).all()
    for t in tickets:
        t.cluster_label = new_lbl
    sops = db.query(SOPDoc).filter(SOPDoc.cluster_label == payload.old_label).all()
    for s in sops:
        s.cluster_label = new_lbl
    db.commit()
    return {"old_label": payload.old_label, "new_label": new_lbl, "updated_tickets": len(tickets)}


@router.patch("/tickets/{ticket_id}/cluster", response_model=TicketOut)
def assign_ticket_cluster(
    ticket_id: int, payload: TicketClusterAssignRequest, db: Session = Depends(get_db)
):
    ticket = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")
    lbl = payload.cluster_label.strip() if payload.cluster_label else None
    if lbl:
        existing_cat = db.query(TicketCategory).filter(TicketCategory.name == lbl).first()
        if not existing_cat:
            db.add(TicketCategory(name=lbl, is_locked=False, is_approved=False))
    ticket.cluster_label = lbl
    ticket.category_pending_approval = False
    db.commit()
    db.refresh(ticket)
    return ticket


@router.get("", response_model=list[SOPDocOut])
def list_sops(db: Session = Depends(get_db)):
    return db.query(SOPDoc).order_by(SOPDoc.updated_at.desc()).all()


@router.get("/{sop_id}", response_model=SOPDocOut)
def get_sop(sop_id: int, db: Session = Depends(get_db)):
    sop = db.query(SOPDoc).filter(SOPDoc.id == sop_id).first()
    if not sop:
        raise HTTPException(status_code=404, detail="SOP not found")
    return sop


@router.post("", response_model=SOPDocOut)
def create_sop(payload: SOPDocCreate, db: Session = Depends(get_db)):
    sop = SOPDoc(
        title=payload.title.strip(),
        domain_item=payload.domain_item.strip(),
        category=payload.category.strip(),
        cluster_label=payload.cluster_label,
        status=payload.status,
        content=payload.content.strip(),
        source_ticket_refs=json.dumps(payload.source_ticket_refs),
    )
    db.add(sop)
    db.flush()
    index_sop(db, sop)
    db.commit()
    db.refresh(sop)
    return sop


@router.patch("/{sop_id}", response_model=SOPDocOut)
def update_sop(sop_id: int, payload: SOPDocUpdate, db: Session = Depends(get_db)):
    sop = db.query(SOPDoc).filter(SOPDoc.id == sop_id).first()
    if not sop:
        raise HTTPException(status_code=404, detail="SOP not found")
    if payload.title is not None:
        sop.title = payload.title.strip()
    if payload.domain_item is not None:
        sop.domain_item = payload.domain_item.strip()
    if payload.category is not None:
        sop.category = payload.category.strip()
    if payload.cluster_label is not None:
        sop.cluster_label = payload.cluster_label.strip() or None
    if payload.status is not None:
        sop.status = payload.status
    if payload.content is not None:
        sop.content = payload.content.strip()
    if payload.source_ticket_refs is not None:
        sop.source_ticket_refs = json.dumps(payload.source_ticket_refs)
    db.flush()
    index_sop(db, sop)
    db.commit()
    db.refresh(sop)
    return sop


@router.patch("/{sop_id}/approve", response_model=SOPDocOut, dependencies=[Depends(require_roles("admin"))])
def approve_sop(sop_id: int, db: Session = Depends(get_db)):
    sop = db.query(SOPDoc).filter(SOPDoc.id == sop_id).first()
    if not sop:
        raise HTTPException(status_code=404, detail="SOP not found")
    sop.is_approved = True
    db.commit()
    db.refresh(sop)
    return sop


@router.delete("/{sop_id}", dependencies=[Depends(require_roles("admin"))])
def delete_sop(sop_id: int, db: Session = Depends(get_db)):
    sop = db.query(SOPDoc).filter(SOPDoc.id == sop_id).first()
    if not sop:
        raise HTTPException(status_code=404, detail="SOP not found")
    db.delete(sop)
    db.commit()
    return {"deleted": True}


class AiCategoryRequest(BaseModel):
    cluster_label: str = Field(..., min_length=1, max_length=160)


@router.post("/categories/ai-suggest-name", dependencies=[Depends(rate_limit_dependency("ai"))])
def ai_suggest_category_name(payload: AiCategoryRequest, db: Session = Depends(get_db)):
    tickets = (
        db.query(Ticket)
        .options(load_only(Ticket.reference, Ticket.summary, Ticket.item_name))
        .filter(Ticket.cluster_label == payload.cluster_label)
        .limit(10)
        .all()
    )
    if not tickets:
        raise HTTPException(status_code=404, detail="No tickets found in this category")
    samples = "\n".join(f"- [{t.item_name}] {t.summary}" for t in tickets)
    llm = get_llm()
    res = llm.chat(
        messages=[
            {
                "role": "system",
                "content": "You name incident categories. Return ONLY a concise 2-4 word Title Case category name based on these tickets. No quotes, no punctuation.",
            },
            {"role": "user", "content": samples},
        ],
        temperature=0.0,
        max_tokens=30,
    )
    suggested = res.content.strip().strip('"').strip("'")[:120]
    return {"old_label": payload.cluster_label, "suggested_label": suggested or payload.cluster_label}


@router.post("/ai-draft", dependencies=[Depends(rate_limit_dependency("ai"))])
def ai_draft_sop(payload: AiCategoryRequest, db: Session = Depends(get_db)):
    tickets = (
        db.query(Ticket)
        .options(selectinload(Ticket.logs))
        .filter(Ticket.cluster_label == payload.cluster_label)
        .order_by(Ticket.id.desc())
        .limit(8)
        .all()
    )
    if not tickets:
        raise HTTPException(status_code=404, detail="No tickets found in this category")
    lines: list[str] = []
    refs: list[str] = []
    unique_summaries: list[str] = []
    seen_sum: set[str] = set()
    domain = tickets[0].item_name or "General"
    for t in tickets:
        refs.append(t.reference)
        s_clean = (t.summary or "").strip()
        if s_clean and s_clean not in seen_sum:
            seen_sum.add(s_clean)
            unique_summaries.append(s_clean)
        log_txt = "; ".join(f"[{lg.log_type}] {strip_html(lg.content)[:200]}" for lg in t.logs[:3])
        lines.append(
            f"Ticket #{t.reference} ({t.item_name}): {t.summary}\n"
            f"  Desc: {strip_html(t.description)[:250]}\n"
            f"  Logs: {log_txt or 'None'}"
        )

    llm = get_llm()
    res = llm.chat(
        messages=[
            {
                "role": "system",
                "content": (
                    "Draft a clear, actionable support SOP / Runbook from the resolved tickets below. "
                    "Keep the unique ticket summary patterns verbatim under 'Symptom / Issue Pattern' so future ticket matching is strong. "
                    "Return JSON with {\"title\": \"SOP: ...\", \"resolution_html\": \"<p>Clear investigation and resolution steps...</p>\"}."
                ),
            },
            {"role": "user", "content": "\n".join(lines)},
        ],
        temperature=0.0,
        max_tokens=1000,
        json_mode=True,
    )
    pattern_items = "".join(f"<li>{s}</li>" for s in unique_summaries[:8])
    try:
        parsed = json.loads(res.content.strip())
        title = str(parsed.get("title") or f"SOP: {payload.cluster_label}")[:240]
        resolution_html = str(parsed.get("resolution_html") or parsed.get("content") or res.content.strip())
    except Exception:
        title = f"SOP: {payload.cluster_label}"
        resolution_html = f"<p>{res.content.strip()}</p>"

    content_html = (
        f"<h3>Symptom / Issue Pattern</h3>"
        f"<ul>{pattern_items}</ul>"
        f"<h3>Investigation &amp; Resolution</h3>"
        f"{resolution_html}"
    )

    return {
        "title": title,
        "domain_item": domain,
        "cluster_label": payload.cluster_label,
        "content": content_html,
        "source_ticket_refs": refs,
    }
