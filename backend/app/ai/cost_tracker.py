from datetime import date, datetime
import math
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.models import ModelPricingConfig, RateLimitBucket, UsageLog


def _default_pricing_rows() -> list[dict]:
    settings = get_settings()
    free_120b = settings.GROQ_GPT_OSS_120B_FREE_TIER
    return [
        {
            "provider": "groq",
            "model_id": "openai/gpt-oss-120b",
            "model_type": "llm",
            "is_free_tier": free_120b,
            "actual_input_per_1m_usd": 0.0 if free_120b else 0.33,
            "actual_cached_input_per_1m_usd": 0.0 if free_120b else 0.17,
            "actual_output_per_1m_usd": 0.0 if free_120b else 0.71,
            "reference_input_per_1m_usd": 0.33,
            "reference_cached_input_per_1m_usd": 0.17,
            "reference_output_per_1m_usd": 0.71,
        },
        {
            "provider": "groq",
            "model_id": "openai/gpt-oss-20b",
            "model_type": "llm",
            "is_free_tier": False,
            "actual_input_per_1m_usd": 0.17,
            "actual_cached_input_per_1m_usd": 0.09,
            "actual_output_per_1m_usd": 0.36,
            "reference_input_per_1m_usd": 0.17,
            "reference_cached_input_per_1m_usd": 0.09,
            "reference_output_per_1m_usd": 0.36,
        },
        {
            "provider": "cloudflare",
            "model_id": "@cf/baai/bge-small-en-v1.5",
            "model_type": "embedding",
            "is_free_tier": True,
            "actual_input_per_1m_usd": 0.0,
            "actual_cached_input_per_1m_usd": 0.0,
            "actual_output_per_1m_usd": 0.0,
            "reference_input_per_1m_usd": 0.020,
            "reference_cached_input_per_1m_usd": 0.0,
            "reference_output_per_1m_usd": 0.0,
        },
        {
            "provider": "openai",
            "model_id": "text-embedding-3-small",
            "model_type": "embedding",
            "is_free_tier": False,
            "actual_input_per_1m_usd": 0.020,
            "actual_cached_input_per_1m_usd": 0.0,
            "actual_output_per_1m_usd": 0.0,
            "reference_input_per_1m_usd": 0.020,
            "reference_cached_input_per_1m_usd": 0.0,
            "reference_output_per_1m_usd": 0.0,
        },
    ]


def seed_pricing_config(db: Session) -> None:
    """Idempotently seed default LLM & embedding pricing rows."""
    if db.query(ModelPricingConfig.id).first() is not None:
        return
    for item in _default_pricing_rows():
        db.add(ModelPricingConfig(**item))
    db.commit()


def _find_pricing(db: Session, model_id: str) -> ModelPricingConfig | None:
    if not model_id:
        return None
    row = db.query(ModelPricingConfig).filter(ModelPricingConfig.model_id == model_id).first()
    if row is None and model_id in {"hashing-ngram-384", "BAAI/bge-small-en-v1.5"}:
        # Map local/test fallback embedding models to @cf/baai/bge-small-en-v1.5 reference rate for shadow profiling
        row = db.query(ModelPricingConfig).filter(ModelPricingConfig.model_id == "@cf/baai/bge-small-en-v1.5").first()
    return row


def compute_cost_usd(
    db: Session,
    model_id: str,
    prompt_tokens: int,
    cached_tokens: int = 0,
    completion_tokens: int = 0,
) -> tuple[float, float]:
    """Return (actual_cost_usd, shadow_cost_usd)."""
    pricing = _find_pricing(db, model_id)
    if pricing is None:
        return 0.0, 0.0

    uncached_in = max(0, prompt_tokens - cached_tokens)
    shadow = (
        uncached_in * pricing.reference_input_per_1m_usd
        + cached_tokens * pricing.reference_cached_input_per_1m_usd
        + completion_tokens * pricing.reference_output_per_1m_usd
    ) / 1_000_000.0

    if pricing.is_free_tier:
        actual = 0.0
    else:
        actual = (
            uncached_in * pricing.actual_input_per_1m_usd
            + cached_tokens * pricing.actual_cached_input_per_1m_usd
            + completion_tokens * pricing.actual_output_per_1m_usd
        ) / 1_000_000.0

    return round(actual, 8), round(shadow, 8)


def increment_daily_counter(db: Session, bucket_key: str, amount: int) -> int:
    """Atomically increment a daily usage counter in rate_limits."""
    if amount <= 0:
        return 0
    now = datetime.utcnow()
    window_start = int(date.today().strftime("%Y%m%d"))
    stmt = text(
        "INSERT INTO rate_limits (bucket_key, window_start, count, updated_at) "
        "VALUES (:k, :w, :amt, :now) "
        "ON CONFLICT (bucket_key, window_start) "
        "DO UPDATE SET count = rate_limits.count + :amt, updated_at = :now "
        "RETURNING count"
    )
    res = db.execute(stmt, {"k": bucket_key, "w": window_start, "amt": amount, "now": now}).scalar()
    return int(res or amount)


def get_daily_counter(db: Session, bucket_key: str) -> int:
    window_start = int(date.today().strftime("%Y%m%d"))
    row = (
        db.query(RateLimitBucket)
        .filter(RateLimitBucket.bucket_key == bucket_key, RateLimitBucket.window_start == window_start)
        .first()
    )
    return int(row.count) if row else 0


def record_usage(
    db: Session,
    *,
    operation: str,
    outcome: str = "miss",
    provider: str = "",
    model_id: str = "",
    prompt_tokens: int = 0,
    cached_tokens: int = 0,
    completion_tokens: int = 0,
    is_estimated: bool = False,
    latency_ms: int = 0,
    is_multiturn: bool = False,
    ticket_id: int | None = None,
    request_id: str = "",
    session_id: str = "",
    trace_id: str = "",
    created_by_user_id: str = "demo-admin",
    blocked_code: str | None = None,
    execution_mode: str = "cloud",
) -> UsageLog:
    """Persist a UsageLog entry and update daily hard-cap counters when applicable."""
    total_tokens = prompt_tokens + completion_tokens
    actual_cost, shadow_cost = compute_cost_usd(
        db,
        model_id=model_id,
        prompt_tokens=prompt_tokens,
        cached_tokens=cached_tokens,
        completion_tokens=completion_tokens,
    )

    entry = UsageLog(
        request_id=request_id,
        session_id=session_id,
        trace_id=trace_id,
        created_by_user_id=created_by_user_id,
        operation=operation,
        execution_mode=execution_mode,
        outcome=outcome,
        blocked_code=blocked_code,
        provider=provider,
        model_id=model_id,
        prompt_tokens=prompt_tokens,
        cached_tokens=cached_tokens,
        completion_tokens=completion_tokens,
        total_tokens=total_tokens,
        is_estimated=is_estimated,
        actual_cost_usd=actual_cost,
        shadow_cost_usd=shadow_cost,
        latency_ms=latency_ms,
        is_multiturn=is_multiturn,
        ticket_id=ticket_id,
    )
    db.add(entry)

    today_str = date.today().isoformat()
    if operation in {"copilot", "copilot_chat"} and outcome == "miss":
        increment_daily_counter(db, f"daily:llm:{today_str}", 1)
    elif operation in {"query_embed", "ingest_ticket", "ingest_sop", "ingest_event", "reindex"} and prompt_tokens > 0:
        increment_daily_counter(db, f"daily:embed_tokens:{today_str}", prompt_tokens)

    db.flush()
    return entry


def _percentile(sorted_vals: list[int], p: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = (len(sorted_vals) - 1) * p
    lo = math.floor(idx)
    hi = math.ceil(idx)
    if lo == hi:
        return float(sorted_vals[lo])
    return sorted_vals[lo] * (hi - idx) + sorted_vals[hi] * (idx - lo)


def get_cost_metrics(db: Session) -> dict:
    """Aggregate LLM + embedding telemetry, actual vs shadow USD, and 1K-request projections."""
    settings = get_settings()
    logs: list[UsageLog] = db.query(UsageLog).order_by(UsageLog.timestamp.asc()).all()

    llm_ops = {"copilot", "copilot_chat"}
    query_embed_ops = {"query_embed"}
    ingest_embed_ops = {"ingest_ticket", "ingest_sop", "ingest_event", "reindex"}

    llm_prompt = llm_cached = llm_comp = 0
    llm_actual = llm_shadow = 0.0
    embed_query_tokens = embed_ingest_tokens = 0
    embed_actual = embed_shadow = 0.0
    estimated_rows = 0

    outcome_counts: dict[str, int] = {}
    latencies: list[int] = []
    multiturn_stats = {"count": 0, "tokens": 0, "actual_usd": 0.0, "shadow_usd": 0.0}
    standalone_stats = {"count": 0, "tokens": 0, "actual_usd": 0.0, "shadow_usd": 0.0}

    miss_llm_actual: list[float] = []
    miss_llm_shadow: list[float] = []
    ai_request_count = 0
    ai_cache_hits = 0
    by_model: dict[str, dict] = {}

    for r in logs:
        outcome_counts[r.outcome] = outcome_counts.get(r.outcome, 0) + 1
        if r.is_estimated:
            estimated_rows += 1
        if r.latency_ms > 0:
            latencies.append(r.latency_ms)

        if r.model_id:
            m_entry = by_model.setdefault(
                r.model_id,
                {
                    "prompt_tokens": 0,
                    "cached_tokens": 0,
                    "completion_tokens": 0,
                    "total_tokens": 0,
                    "actual_cost_usd": 0.0,
                    "shadow_cost_usd": 0.0,
                    "calls": 0,
                },
            )
            m_entry["prompt_tokens"] += r.prompt_tokens
            m_entry["cached_tokens"] += r.cached_tokens
            m_entry["completion_tokens"] += r.completion_tokens
            m_entry["total_tokens"] += r.total_tokens
            m_entry["actual_cost_usd"] = round(m_entry["actual_cost_usd"] + r.actual_cost_usd, 6)
            m_entry["shadow_cost_usd"] = round(m_entry["shadow_cost_usd"] + r.shadow_cost_usd, 6)
            m_entry["calls"] += 1

        if r.operation in llm_ops:
            ai_request_count += 1
            if r.outcome in {"exact_hit", "semantic_hit"}:
                ai_cache_hits += 1
            elif r.outcome == "miss":
                miss_llm_actual.append(r.actual_cost_usd)
                miss_llm_shadow.append(r.shadow_cost_usd)

            llm_prompt += r.prompt_tokens
            llm_cached += r.cached_tokens
            llm_comp += r.completion_tokens
            llm_actual += r.actual_cost_usd
            llm_shadow += r.shadow_cost_usd

            target = multiturn_stats if r.is_multiturn else standalone_stats
            target["count"] += 1
            target["tokens"] += r.total_tokens
            target["actual_usd"] += r.actual_cost_usd
            target["shadow_usd"] += r.shadow_cost_usd

        elif r.operation in query_embed_ops:
            embed_query_tokens += r.prompt_tokens
            embed_actual += r.actual_cost_usd
            embed_shadow += r.shadow_cost_usd
        elif r.operation in ingest_embed_ops:
            embed_ingest_tokens += r.prompt_tokens
            embed_actual += r.actual_cost_usd
            embed_shadow += r.shadow_cost_usd

    latencies.sort()
    avg_lat = round(sum(latencies) / len(latencies), 1) if latencies else 0.0
    p50_lat = round(_percentile(latencies, 0.50), 1)
    p95_lat = round(_percentile(latencies, 0.95), 1)

    avg_miss_actual = (sum(miss_llm_actual) / len(miss_llm_actual)) if miss_llm_actual else 0.0
    avg_miss_shadow = (sum(miss_llm_shadow) / len(miss_llm_shadow)) if miss_llm_shadow else 0.0
    observed_hit_rate = (ai_cache_hits / ai_request_count) if ai_request_count else 0.0

    scenarios = {}
    for pct in (25, 35, 50, 60, 75):
        hit_frac = pct / 100.0
        scenarios[f"{pct}%"] = {
            "actual_usd": round(1000.0 * (1.0 - hit_frac) * avg_miss_actual, 4),
            "shadow_usd": round(1000.0 * (1.0 - hit_frac) * avg_miss_shadow, 4),
        }

    today_str = date.today().isoformat()
    llm_used = get_daily_counter(db, f"daily:llm:{today_str}")
    embed_used = get_daily_counter(db, f"daily:embed_tokens:{today_str}")

    return {
        "total_events": len(logs),
        "ai_requests": ai_request_count,
        "cache_hit_rate": round(observed_hit_rate, 4),
        "is_estimated_count": estimated_rows,
        "llm": {
            "prompt_tokens": llm_prompt,
            "cached_tokens": llm_cached,
            "completion_tokens": llm_comp,
            "total_tokens": llm_prompt + llm_comp,
            "actual_cost_usd": round(llm_actual, 6),
            "shadow_cost_usd": round(llm_shadow, 6),
        },
        "embedding": {
            "query_tokens": embed_query_tokens,
            "ingestion_tokens": embed_ingest_tokens,
            "total_tokens": embed_query_tokens + embed_ingest_tokens,
            "actual_cost_usd": round(embed_actual, 6),
            "shadow_cost_usd": round(embed_shadow, 6),
        },
        "totals": {
            "actual_cost_usd": round(llm_actual + embed_actual, 6),
            "shadow_cost_usd": round(llm_shadow + embed_shadow, 6),
        },
        "latency_ms": {
            "avg": avg_lat,
            "p50": p50_lat,
            "p95": p95_lat,
        },
        "outcomes": outcome_counts,
        "multiturn_vs_standalone": {
            "multiturn": {
                "count": multiturn_stats["count"],
                "tokens": multiturn_stats["tokens"],
                "actual_usd": round(multiturn_stats["actual_usd"], 6),
                "shadow_usd": round(multiturn_stats["shadow_usd"], 6),
            },
            "standalone": {
                "count": standalone_stats["count"],
                "tokens": standalone_stats["tokens"],
                "actual_usd": round(standalone_stats["actual_usd"], 6),
                "shadow_usd": round(standalone_stats["shadow_usd"], 6),
            },
        },
        "daily_caps": {
            "llm_calls_used": llm_used,
            "llm_calls_cap": settings.DAILY_LLM_CALL_CAP,
            "embed_tokens_used": embed_used,
            "embed_tokens_cap": settings.DAILY_EMBED_TOKEN_CAP,
        },
        "by_model": by_model,
        "active_models": {
            "llm_model": settings.LLM_MODEL,
            "embedding_model": settings.EMBEDDING_MODEL,
        },
        "projected_per_1k_requests": {
            "baseline_0_cache": {
                "actual_usd": round(1000.0 * avg_miss_actual, 4),
                "shadow_usd": round(1000.0 * avg_miss_shadow, 4),
            },
            "observed_blended": {
                "actual_usd": round(1000.0 * (1.0 - observed_hit_rate) * avg_miss_actual, 4),
                "shadow_usd": round(1000.0 * (1.0 - observed_hit_rate) * avg_miss_shadow, 4),
            },
            "scenarios": scenarios,
        },
    }
