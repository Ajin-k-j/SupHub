from contextlib import asynccontextmanager
import logging
import os
import time
import uuid
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.ai.cost_tracker import seed_pricing_config
from app.api import (
    routes_agent,
    routes_auth,
    routes_events,
    routes_metrics,
    routes_search,
    routes_shifts,
    routes_sops,
    routes_tickets,
)
from app.config import get_settings
from app.db.database import SessionLocal, init_db

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("suphub")
settings = get_settings()

# Propagate LangSmith env vars when configured in Settings
if settings.LANGSMITH_TRACING:
    os.environ["LANGSMITH_TRACING"] = "true"
    if settings.LANGSMITH_API_KEY:
        os.environ["LANGSMITH_API_KEY"] = settings.LANGSMITH_API_KEY
    if settings.LANGSMITH_PROJECT:
        os.environ["LANGSMITH_PROJECT"] = settings.LANGSMITH_PROJECT
    if settings.LANGSMITH_ENDPOINT:
        os.environ["LANGSMITH_ENDPOINT"] = settings.LANGSMITH_ENDPOINT


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    db = SessionLocal()
    try:
        seed_pricing_config(db)
    finally:
        db.close()

    if settings.EMBEDDING_PROVIDER.lower() == "fastembed":
        from app.ai.embeddings import get_embedding_provider

        get_embedding_provider()
    yield


app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def request_id_and_logging_middleware(request: Request, call_next):
    req_id = request.headers.get("X-Request-ID") or uuid.uuid4().hex[:16]
    request.state.request_id = req_id
    t0 = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception as exc:
        logger.exception("Unhandled error request_id=%s path=%s", req_id, request.url.path)
        if settings.APP_ENV.lower() == "production":
            return JSONResponse(
                status_code=500,
                content={"detail": "Internal server error", "request_id": req_id},
                headers={"X-Request-ID": req_id},
            )
        raise exc
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    response.headers["X-Request-ID"] = req_id
    logger.info("%s %s status=%d duration_ms=%d req_id=%s", request.method, request.url.path, response.status_code, elapsed_ms, req_id)
    return response


app.include_router(routes_auth.router)
app.include_router(routes_agent.router)
app.include_router(routes_shifts.router)
app.include_router(routes_tickets.router)
app.include_router(routes_events.router)
app.include_router(routes_sops.router)
app.include_router(routes_search.router)
app.include_router(routes_metrics.router)


@app.get("/health")
def health_check():
    return {
        "status": "ok",
        "app": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "environment": settings.APP_ENV,
        "db_dialect": "postgresql" if settings.is_postgres else "sqlite",
        "vector_store": settings.VECTOR_STORE_BACKEND,
        "embedding_provider": settings.EMBEDDING_PROVIDER,
        "embedding_model": settings.EMBEDDING_MODEL,
        "embedding_pooling": settings.EMBEDDING_POOLING,
        "llm_provider": settings.LLM_PROVIDER,
        "llm_model": settings.LLM_MODEL,
        "langsmith_tracing": settings.LANGSMITH_TRACING,
        "demo_gate_enabled": bool(settings.DEMO_ACCESS_CODE.strip()),
    }
