from collections.abc import Generator
import os
from urllib.parse import urlparse
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.pool import NullPool

from app.config import get_settings

settings = get_settings()


def build_engine(database_url: str | None = None):
    """Build a SQLAlchemy engine with Supabase Shared Pooler (port 6543) & SQLite safety."""
    url = database_url or settings.normalized_database_url
    if url.startswith("sqlite"):
        return create_engine(url, connect_args={"check_same_thread": False}, future=True)

    parsed = urlparse(url)
    is_tx_pooler = parsed.port == 6543 or "pooler.supabase.com" in (parsed.hostname or "")
    is_serverless = bool(os.getenv("VERCEL") or os.getenv("AWS_LAMBDA_FUNCTION_NAME"))
    connect_args = {"prepare_threshold": None} if (is_tx_pooler and parsed.port == 6543) else {}

    if is_serverless and is_tx_pooler and parsed.port == 6543:
        # On serverless functions (Vercel), use NullPool so connections close cleanly per invocation
        return create_engine(url, poolclass=NullPool, connect_args=connect_args, future=True)

    # On persistent servers (local uvicorn / Render), reuse pooled connections to avoid TLS handshake per request
    return create_engine(
        url,
        pool_size=5,
        max_overflow=5,
        pool_pre_ping=True,
        connect_args=connect_args,
        future=True,
    )


engine = build_engine()
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, future=True)


class Base(DeclarativeBase):
    """Base class for all SQLAlchemy ORM models."""


def get_db() -> Generator[Session, None, None]:
    """Yield a transactional database session per request."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _sqlite_add_col_if_missing(conn, table: str, col: str, ddl: str) -> None:
    cols = {r[1] for r in conn.execute(text(f"PRAGMA table_info({table})")).fetchall()}
    if col not in cols:
        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {ddl}"))


def init_db(target_engine=None) -> None:
    """Create all database tables and apply dialect-safe column/extension migrations."""
    from app.db import models  # noqa: F401

    eng = target_engine or engine
    is_sqlite = str(eng.url).startswith("sqlite")

    if not is_sqlite:
        with eng.begin() as conn:
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))

    Base.metadata.create_all(bind=eng)

    if is_sqlite:
        with eng.begin() as conn:
            _sqlite_add_col_if_missing(
                conn, "tickets", "category_pending_approval", "category_pending_approval BOOLEAN NOT NULL DEFAULT 0"
            )
            _sqlite_add_col_if_missing(
                conn, "tickets", "created_by_user_id", "created_by_user_id VARCHAR(120) DEFAULT 'demo-admin'"
            )
            _sqlite_add_col_if_missing(
                conn, "investigation_logs", "created_by_user_id", "created_by_user_id VARCHAR(120) DEFAULT 'demo-admin'"
            )
            _sqlite_add_col_if_missing(
                conn, "major_events", "created_by_user_id", "created_by_user_id VARCHAR(120) DEFAULT 'demo-admin'"
            )
            _sqlite_add_col_if_missing(
                conn, "sop_docs", "is_approved", "is_approved BOOLEAN NOT NULL DEFAULT 0"
            )
            _sqlite_add_col_if_missing(
                conn, "sop_docs", "created_by_user_id", "created_by_user_id VARCHAR(120) DEFAULT 'demo-admin'"
            )
            _sqlite_add_col_if_missing(
                conn, "vector_chunks", "embedding_model", "embedding_model VARCHAR(160) DEFAULT ''"
            )
            _sqlite_add_col_if_missing(
                conn, "vector_chunks", "embedding_pooling", "embedding_pooling VARCHAR(32) DEFAULT 'cls'"
            )
            _sqlite_add_col_if_missing(
                conn, "vector_chunks", "content_hash", "content_hash VARCHAR(64) DEFAULT ''"
            )
            _sqlite_add_col_if_missing(
                conn, "vector_chunks", "updated_at", "updated_at DATETIME"
            )
    else:
        insp = inspect(eng)
        with eng.begin() as conn:
            if insp.has_table("tickets"):
                conn.execute(text("ALTER TABLE tickets ADD COLUMN IF NOT EXISTS category_pending_approval BOOLEAN NOT NULL DEFAULT FALSE"))
                conn.execute(text("ALTER TABLE tickets ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(120) DEFAULT 'demo-admin'"))
            if insp.has_table("investigation_logs"):
                conn.execute(text("ALTER TABLE investigation_logs ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(120) DEFAULT 'demo-admin'"))
            if insp.has_table("major_events"):
                conn.execute(text("ALTER TABLE major_events ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(120) DEFAULT 'demo-admin'"))
            if insp.has_table("sop_docs"):
                conn.execute(text("ALTER TABLE sop_docs ADD COLUMN IF NOT EXISTS is_approved BOOLEAN NOT NULL DEFAULT FALSE"))
                conn.execute(text("ALTER TABLE sop_docs ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(120) DEFAULT 'demo-admin'"))
            if insp.has_table("vector_chunks"):
                conn.execute(text("ALTER TABLE vector_chunks ADD COLUMN IF NOT EXISTS embedding vector(384)"))
                conn.execute(text("ALTER TABLE vector_chunks ADD COLUMN IF NOT EXISTS embedding_model VARCHAR(160) DEFAULT ''"))
                conn.execute(text("ALTER TABLE vector_chunks ADD COLUMN IF NOT EXISTS embedding_pooling VARCHAR(32) DEFAULT 'cls'"))
                conn.execute(text("ALTER TABLE vector_chunks ADD COLUMN IF NOT EXISTS content_hash VARCHAR(64) DEFAULT ''"))
                conn.execute(text("ALTER TABLE vector_chunks ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP"))
