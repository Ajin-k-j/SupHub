from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.ai.cost_tracker import get_cost_metrics, seed_pricing_config
from app.ai.guardrails import get_guardrail_counters
from app.db.database import get_db
from app.db.models import AIResponseCache, ModelPricingConfig, UsageLog
from app.security import require_roles

router = APIRouter(
    prefix="/api/metrics",
    tags=["metrics"],
    dependencies=[Depends(require_roles("engineer", "admin"))],
)


class PricingUpdateRequest(BaseModel):
    is_free_tier: bool | None = None
    actual_input_per_1m_usd: float | None = None
    actual_cached_input_per_1m_usd: float | None = None
    actual_output_per_1m_usd: float | None = None
    reference_input_per_1m_usd: float | None = None
    reference_cached_input_per_1m_usd: float | None = None
    reference_output_per_1m_usd: float | None = None


@router.get("/cost")
def get_cost_summary(db: Session = Depends(get_db)):
    seed_pricing_config(db)
    return get_cost_metrics(db)


@router.delete("/cost", dependencies=[Depends(require_roles("admin"))])
def reset_cost_logs(db: Session = Depends(get_db)):
    deleted = db.query(UsageLog).delete()
    db.commit()
    return {"deleted_usage_logs": deleted}


@router.get("/pricing")
def list_pricing_config(db: Session = Depends(get_db)):
    seed_pricing_config(db)
    rows = db.query(ModelPricingConfig).order_by(ModelPricingConfig.model_type.asc(), ModelPricingConfig.model_id.asc()).all()
    return [
        {
            "id": r.id,
            "provider": r.provider,
            "model_id": r.model_id,
            "model_type": r.model_type,
            "is_free_tier": r.is_free_tier,
            "actual_input_per_1m_usd": r.actual_input_per_1m_usd,
            "actual_cached_input_per_1m_usd": r.actual_cached_input_per_1m_usd,
            "actual_output_per_1m_usd": r.actual_output_per_1m_usd,
            "reference_input_per_1m_usd": r.reference_input_per_1m_usd,
            "reference_cached_input_per_1m_usd": r.reference_cached_input_per_1m_usd,
            "reference_output_per_1m_usd": r.reference_output_per_1m_usd,
            "updated_at": r.updated_at,
        }
        for r in rows
    ]


@router.patch("/pricing/{model_id:path}", dependencies=[Depends(require_roles("admin"))])
def update_pricing_config(
    model_id: str,
    payload: PricingUpdateRequest,
    db: Session = Depends(get_db),
):
    seed_pricing_config(db)
    row = db.query(ModelPricingConfig).filter(ModelPricingConfig.model_id == model_id).first()
    if not row:
        raise HTTPException(status_code=404, detail=f"Pricing config for model '{model_id}' not found")

    if payload.is_free_tier is not None:
        row.is_free_tier = payload.is_free_tier
    if payload.actual_input_per_1m_usd is not None:
        row.actual_input_per_1m_usd = max(0.0, payload.actual_input_per_1m_usd)
    if payload.actual_cached_input_per_1m_usd is not None:
        row.actual_cached_input_per_1m_usd = max(0.0, payload.actual_cached_input_per_1m_usd)
    if payload.actual_output_per_1m_usd is not None:
        row.actual_output_per_1m_usd = max(0.0, payload.actual_output_per_1m_usd)
    if payload.reference_input_per_1m_usd is not None:
        row.reference_input_per_1m_usd = max(0.0, payload.reference_input_per_1m_usd)
    if payload.reference_cached_input_per_1m_usd is not None:
        row.reference_cached_input_per_1m_usd = max(0.0, payload.reference_cached_input_per_1m_usd)
    if payload.reference_output_per_1m_usd is not None:
        row.reference_output_per_1m_usd = max(0.0, payload.reference_output_per_1m_usd)

    row.updated_at = datetime.utcnow()
    db.commit()
    db.refresh(row)
    return {
        "model_id": row.model_id,
        "is_free_tier": row.is_free_tier,
        "actual_input_per_1m_usd": row.actual_input_per_1m_usd,
        "actual_cached_input_per_1m_usd": row.actual_cached_input_per_1m_usd,
        "actual_output_per_1m_usd": row.actual_output_per_1m_usd,
        "reference_input_per_1m_usd": row.reference_input_per_1m_usd,
        "reference_cached_input_per_1m_usd": row.reference_cached_input_per_1m_usd,
        "reference_output_per_1m_usd": row.reference_output_per_1m_usd,
    }


@router.get("/cache")
def get_cache_stats(db: Session = Depends(get_db)):
    now = datetime.utcnow()
    rows = db.query(AIResponseCache).all()
    active_rows = [r for r in rows if r.expires_at > now]
    total_hits = sum(r.hit_count for r in rows)
    return {
        "total_entries": len(rows),
        "active_entries": len(active_rows),
        "total_cache_hits": total_hits,
    }


@router.delete("/cache", dependencies=[Depends(require_roles("admin"))])
def clear_cache(db: Session = Depends(get_db)):
    deleted = db.query(AIResponseCache).delete()
    db.commit()
    return {"deleted_cache_entries": deleted}


@router.get("/guardrails")
def get_guardrails_stats(db: Session = Depends(get_db)):
    blocked_rows = db.query(UsageLog).filter(UsageLog.outcome == "blocked").count()
    return {
        "runtime_counters": get_guardrail_counters(),
        "persisted_blocked_requests": blocked_rows,
    }
