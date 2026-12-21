from datetime import datetime, date
import json
import numpy as np
from pgvector.sqlalchemy import Vector
from sqlalchemy import BigInteger, Boolean, Date, DateTime, Float, ForeignKey, Integer, LargeBinary, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.types import TypeDecorator

from app.db.database import Base


class PortableVector(TypeDecorator):
    """Dialect-safe vector column: pgvector(dim) on PostgreSQL, LargeBinary on SQLite."""

    impl = LargeBinary
    cache_ok = True
    comparator_factory = Vector.comparator_factory

    def __init__(self, dim: int = 384):
        super().__init__()
        self.dim = dim

    def load_dialect_impl(self, dialect):
        if dialect.name == "postgresql":
            return dialect.type_descriptor(Vector(self.dim))
        return dialect.type_descriptor(LargeBinary())

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        arr = np.asarray(value, dtype=np.float32)
        if dialect.name == "postgresql":
            return arr.tolist()
        return arr.tobytes()

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        if isinstance(value, (bytes, bytearray, memoryview)):
            return np.frombuffer(value, dtype=np.float32).tolist()
        if isinstance(value, str):
            return json.loads(value)
        return list(value)


class ShiftSession(Base):
    """Represents an operational support shift (S1, S2, S3)."""

    __tablename__ = "shift_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    shift_code: Mapped[str] = mapped_column(String(16), nullable=False)  # S1, S2, S3
    shift_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    engineer_name: Mapped[str] = mapped_column(String(120), nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="ACTIVE", nullable=False)  # ACTIVE | HANDED_OVER
    handover_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    logs: Mapped[list["InvestigationLog"]] = relationship(back_populates="shift")


class HandoverEntry(Base):
    """Stores one handover comment entry per (shift, ticket) instead of polluting InvestigationLogs."""

    __tablename__ = "handover_entries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    shift_id: Mapped[int] = mapped_column(ForeignKey("shift_sessions.id", ondelete="CASCADE"), nullable=False, index=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(32), default="OPEN", nullable=False)
    assigned_user_name: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    summary: Mapped[str] = mapped_column(String(500), default="", nullable=False)
    comments: Mapped[str] = mapped_column(Text, default="", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False, index=True)


class Ticket(Base):
    """Core support ticket entity populated from IFS Assyst exports or manual entry."""

    __tablename__ = "tickets"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    reference: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
    date_time_logged: Mapped[str] = mapped_column(String(64), default="", nullable=False)
    priority: Mapped[str] = mapped_column(String(64), default="3 - MODERATE", nullable=False)
    affected_name: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    item_name: Mapped[str] = mapped_column(String(160), default="", nullable=False, index=True)
    category: Mapped[str] = mapped_column(String(120), default="INCIDENT", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="OPEN", nullable=False, index=True)  # OPEN | CLOSED | MISSING_IN_IMPORT
    summary: Mapped[str] = mapped_column(String(500), default="", nullable=False)
    svd_assigned_name: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    assigned_user_name: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    time_at_location: Mapped[str] = mapped_column(String(64), default="", nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)

    source: Mapped[str] = mapped_column(String(32), default="IFS_IMPORT", nullable=False)  # IFS_IMPORT | MANUAL | HISTORICAL_DUMP
    is_historical: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, index=True)
    missing_from_latest_import: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    closing_comments: Mapped[str | None] = mapped_column(Text, nullable=True)

    first_seen_shift_id: Mapped[int | None] = mapped_column(ForeignKey("shift_sessions.id"), nullable=True)
    last_seen_shift_id: Mapped[int | None] = mapped_column(ForeignKey("shift_sessions.id"), nullable=True)
    closed_in_shift_id: Mapped[int | None] = mapped_column(ForeignKey("shift_sessions.id"), nullable=True)

    cluster_label: Mapped[str | None] = mapped_column(String(160), nullable=True, index=True)
    category_pending_approval: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_by_user_id: Mapped[str | None] = mapped_column(String(120), default="demo-admin", nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False, index=True)

    logs: Mapped[list["InvestigationLog"]] = relationship(
        back_populates="ticket", cascade="all, delete-orphan", order_by="InvestigationLog.created_at.desc()"
    )


class TicketImportHistory(Base):
    """Audit log for each IFS Assyst or historical dump import."""

    __tablename__ = "ticket_import_history"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    import_mode: Mapped[str] = mapped_column(String(32), nullable=False)  # SHIFT_START | HANDOVER_REFRESH | HISTORICAL_DUMP
    shift_id: Mapped[int | None] = mapped_column(ForeignKey("shift_sessions.id"), nullable=True)
    total_rows: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    updated_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    missing_flagged_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    imported_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)


class InvestigationLog(Base):
    """Timestamped action/investigation entry added by support engineers."""

    __tablename__ = "investigation_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), nullable=False, index=True)
    shift_id: Mapped[int | None] = mapped_column(ForeignKey("shift_sessions.id"), nullable=True)
    author: Mapped[str] = mapped_column(String(120), nullable=False)
    log_type: Mapped[str] = mapped_column(String(48), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    created_by_user_id: Mapped[str | None] = mapped_column(String(120), default="demo-admin", nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)

    ticket: Mapped["Ticket"] = relationship(back_populates="logs")
    shift: Mapped["ShiftSession | None"] = relationship(back_populates="logs")


class MajorEvent(Base):
    """Major events, deployments, updates, or known issues tracked by the team."""

    __tablename__ = "major_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    title: Mapped[str] = mapped_column(String(240), nullable=False)
    event_type: Mapped[str] = mapped_column(String(48), default="Update", nullable=False)
    affected_item: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    severity: Mapped[str] = mapped_column(String(32), default="MEDIUM", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="ACTIVE", nullable=False)
    event_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    created_by: Mapped[str] = mapped_column(String(120), default="Support Engineer", nullable=False)
    created_by_user_id: Mapped[str | None] = mapped_column(String(120), default="demo-admin", nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False, index=True)

    tasks: Mapped[list["ShiftTask"]] = relationship(back_populates="major_event", cascade="all, delete-orphan")


class ShiftTask(Base):
    """Shift or daily task, optionally linked to a Major Event."""

    __tablename__ = "shift_tasks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    title: Mapped[str] = mapped_column(String(240), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    due_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    shift_scope: Mapped[str] = mapped_column(String(16), default="ALL_DAY", nullable=False)
    assigned_to: Mapped[str] = mapped_column(String(120), default="", nullable=False)
    is_completed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, index=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    major_event_id: Mapped[int | None] = mapped_column(ForeignKey("major_events.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)

    major_event: Mapped["MajorEvent | None"] = relationship(back_populates="tasks")


class TicketCategory(Base):
    """Managed incident category with human-in-the-loop approval & locking."""

    __tablename__ = "ticket_categories"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(160), unique=True, index=True, nullable=False)
    is_locked: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_approved: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    approved_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False, index=True)


class SOPDoc(Base):
    """Standard Operating Procedure / Runbook document."""

    __tablename__ = "sop_docs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    title: Mapped[str] = mapped_column(String(240), nullable=False)
    domain_item: Mapped[str] = mapped_column(String(160), default="", nullable=False, index=True)
    category: Mapped[str] = mapped_column(String(120), default="", nullable=False)
    cluster_label: Mapped[str | None] = mapped_column(String(160), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="DRAFT", nullable=False)
    is_approved: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    source_ticket_refs: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    created_by_user_id: Mapped[str | None] = mapped_column(String(120), default="demo-admin", nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False, index=True)


class VectorChunk(Base):
    """Vector + text chunk store for Hybrid Search (pgvector on Postgres, bytes on SQLite)."""

    __tablename__ = "vector_chunks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    chunk_key: Mapped[str] = mapped_column(String(128), unique=True, index=True, nullable=False)
    doc_type: Mapped[str] = mapped_column(String(32), index=True, nullable=False)  # ticket | major_event | sop | task
    source_id: Mapped[int] = mapped_column(Integer, index=True, nullable=False)
    source_ref: Mapped[str] = mapped_column(String(128), default="", nullable=False)
    title: Mapped[str] = mapped_column(String(300), default="", nullable=False)
    domain_item: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    chunk_text: Mapped[str] = mapped_column(Text, nullable=False)
    embedding: Mapped[list[float] | None] = mapped_column(PortableVector(384), nullable=True)
    embedding_bytes: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    embedding_dim: Mapped[int] = mapped_column(Integer, nullable=False)
    embedding_model: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    embedding_pooling: Mapped[str] = mapped_column(String(32), default="cls", nullable=False)
    content_hash: Mapped[str] = mapped_column(String(64), default="", nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False, index=True)


class RateLimitBucket(Base):
    """Atomic fixed-window rate limits and daily global usage caps."""

    __tablename__ = "rate_limits"

    bucket_key: Mapped[str] = mapped_column(String(160), primary_key=True)
    window_start: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)


class AIResponseCache(Base):
    """Two-tier exact + semantic cache for AI Copilot and chat responses."""

    __tablename__ = "ai_response_cache"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    exact_key: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
    ticket_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    prompt_version: Mapped[str] = mapped_column(String(32), default="v1", nullable=False)
    question_text: Mapped[str] = mapped_column(Text, default="", nullable=False)
    question_embedding: Mapped[list[float] | None] = mapped_column(PortableVector(384), nullable=True)
    response_json: Mapped[str] = mapped_column(Text, nullable=False)
    sources_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    hit_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)


class ModelPricingConfig(Base):
    """Dynamic pricing table for actual vs shadow cost tracking across LLM and embedding models."""

    __tablename__ = "model_pricing_config"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    provider: Mapped[str] = mapped_column(String(64), nullable=False)
    model_id: Mapped[str] = mapped_column(String(160), unique=True, index=True, nullable=False)
    model_type: Mapped[str] = mapped_column(String(24), nullable=False)  # llm | embedding
    is_free_tier: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    actual_input_per_1m_usd: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    actual_cached_input_per_1m_usd: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    actual_output_per_1m_usd: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    reference_input_per_1m_usd: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    reference_cached_input_per_1m_usd: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    reference_output_per_1m_usd: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False)


class UsageLog(Base):
    """Telemetry log for LLM & embedding usage, cost, cache outcomes, and guardrails (survives ticket clears)."""

    __tablename__ = "usage_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    timestamp: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False, index=True)
    request_id: Mapped[str] = mapped_column(String(64), default="", nullable=False)
    session_id: Mapped[str] = mapped_column(String(128), default="", nullable=False)
    trace_id: Mapped[str] = mapped_column(String(128), default="", nullable=False)
    created_by_user_id: Mapped[str | None] = mapped_column(String(120), default="demo-admin", nullable=True, index=True)
    operation: Mapped[str] = mapped_column(String(48), nullable=False, index=True)
    execution_mode: Mapped[str] = mapped_column(String(32), default="cloud", nullable=False)
    outcome: Mapped[str] = mapped_column(String(32), default="miss", nullable=False, index=True)
    blocked_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    provider: Mapped[str] = mapped_column(String(64), default="", nullable=False)
    model_id: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    prompt_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    cached_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    completion_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    is_estimated: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    actual_cost_usd: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    shadow_cost_usd: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    latency_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    is_multiturn: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    ticket_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
