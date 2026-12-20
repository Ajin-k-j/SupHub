import base64
from datetime import date, datetime
import hashlib
import hmac
import json
import time
from fastapi import Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.ai.cost_tracker import get_daily_counter
from app.config import get_settings
from app.db.database import get_db


class CurrentUser(BaseModel):
    id: str
    role: str
    auth_mode: str


def get_client_ip(request: Request) -> str:
    """Extract client IP safely from X-Forwarded-For or socket peer."""
    xff = request.headers.get("X-Forwarded-For") or request.headers.get("x-forwarded-for")
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first[:64]
    if request.client and request.client.host:
        return request.client.host[:64]
    return "unknown"


def _sign_payload(payload_b64: str, secret: str) -> str:
    sig = hmac.new(secret.encode("utf-8"), payload_b64.encode("utf-8"), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(sig).decode("ascii").rstrip("=")


def create_signed_session_token(user_id: str = "demo-admin", role: str = "admin", ttl_hours: int | None = None) -> str:
    settings = get_settings()
    ttl = ttl_hours if ttl_hours is not None else settings.SESSION_TTL_HOURS
    exp = int(time.time()) + ttl * 3600
    payload = json.dumps({"sub": user_id, "role": role, "exp": exp}, separators=(",", ":")).encode("utf-8")
    payload_b64 = base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")
    sig = _sign_payload(payload_b64, settings.effective_session_secret)
    return f"{payload_b64}.{sig}"


def verify_signed_session_token(token: str) -> CurrentUser | None:
    if not token or "." not in token:
        return None
    try:
        payload_b64, sig = token.split(".", 1)
        settings = get_settings()
        expected_sig = _sign_payload(payload_b64, settings.effective_session_secret)
        if not hmac.compare_digest(sig, expected_sig):
            return None
        padded = payload_b64 + "=" * (-len(payload_b64) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        if int(data.get("exp", 0)) < int(time.time()):
            return None
        return CurrentUser(
            id=str(data.get("sub") or "demo-admin"),
            role=str(data.get("role") or "admin"),
            auth_mode="demo_cookie",
        )
    except Exception:
        return None


def verify_demo_key(candidate: str) -> bool:
    settings = get_settings()
    expected = settings.DEMO_ACCESS_CODE.strip()
    if not expected or not candidate:
        return False
    return hmac.compare_digest(candidate.strip(), expected)


def get_optional_user(request: Request) -> CurrentUser | None:
    """Resolve CurrentUser from HttpOnly signed cookie or X-Demo-Key header without raising."""
    settings = get_settings()
    cookie_val = request.cookies.get(settings.COOKIE_NAME)
    if cookie_val:
        user = verify_signed_session_token(cookie_val)
        if user is not None:
            return user

    header_key = request.headers.get("X-Demo-Key") or request.headers.get("x-demo-key")
    if header_key and verify_demo_key(header_key):
        return CurrentUser(id="demo-admin", role="admin", auth_mode="demo_key")

    return None


def get_current_user(request: Request) -> CurrentUser:
    """
    Single authentication choke point for all protected routes.

    Phase 2 Swap Note (Supabase Auth + RBAC):
    To upgrade to Supabase Auth, replace the cookie/X-Demo-Key check below with
    Bearer JWT verification against `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`,
    map `sub` and custom `app_metadata.role` into `CurrentUser`, and keep all
    route `require_roles(...)` dependencies unchanged.
    """
    user = get_optional_user(request)
    if user is None:
        raise HTTPException(status_code=401, detail="Authentication required. Please unlock with Demo Access Key.")
    return user


def require_roles(*allowed_roles: str):
    """Role-based access control dependency."""

    def _role_checker(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
        if user.role not in allowed_roles:
            raise HTTPException(status_code=403, detail="Insufficient permissions for this action.")
        return user

    return _role_checker


def enforce_rate_limit(db: Session, scope: str, identifier: str, limit_rpm: int) -> None:
    """Atomic DB-backed fixed-window rate limiter (works on Postgres Supavisor & SQLite)."""
    if limit_rpm <= 0:
        return
    now_epoch = int(time.time())
    window_start = now_epoch // 60
    retry_after = max(1, 60 - (now_epoch % 60))
    bucket_key = f"rl:{scope}:{identifier}"

    stmt = text(
        "INSERT INTO rate_limits (bucket_key, window_start, count, updated_at) "
        "VALUES (:k, :w, 1, :now) "
        "ON CONFLICT (bucket_key, window_start) "
        "DO UPDATE SET count = rate_limits.count + 1, updated_at = :now "
        "RETURNING count"
    )
    count = db.execute(stmt, {"k": bucket_key, "w": window_start, "now": datetime.utcnow()}).scalar()
    db.commit()

    if int(count or 0) > limit_rpm:
        raise HTTPException(
            status_code=429,
            detail=f"Rate limit exceeded for {scope}. Please wait {retry_after}s and try again.",
            headers={"Retry-After": str(retry_after)},
        )


def rate_limit_dependency(scope: str):
    """FastAPI dependency enforcing per-IP scoped RPM limits."""

    def _limiter(request: Request, db: Session = Depends(get_db)) -> None:
        settings = get_settings()
        limits = {
            "login": settings.RATE_LIMIT_LOGIN_RPM,
            "ai": settings.RATE_LIMIT_AI_RPM,
            "import": settings.RATE_LIMIT_IMPORT_RPM,
            "default": settings.RATE_LIMIT_DEFAULT_RPM,
        }
        limit_rpm = limits.get(scope, settings.RATE_LIMIT_DEFAULT_RPM)
        ip = get_client_ip(request)
        enforce_rate_limit(db, scope=scope, identifier=ip, limit_rpm=limit_rpm)

    return _limiter


def check_daily_llm_cap(db: Session) -> None:
    """Enforce global daily LLM call cap (only checked on cache misses)."""
    settings = get_settings()
    today_str = date.today().isoformat()
    used = get_daily_counter(db, f"daily:llm:{today_str}")
    if used >= settings.DAILY_LLM_CALL_CAP:
        raise HTTPException(
            status_code=429,
            detail=f"Daily AI call cap ({settings.DAILY_LLM_CALL_CAP}) reached. Cached responses remain available.",
            headers={"Retry-After": "3600"},
        )


def check_daily_embed_cap(db: Session) -> None:
    """Enforce global daily embedding token cap."""
    settings = get_settings()
    today_str = date.today().isoformat()
    used = get_daily_counter(db, f"daily:embed_tokens:{today_str}")
    if used >= settings.DAILY_EMBED_TOKEN_CAP:
        raise HTTPException(
            status_code=429,
            detail=f"Daily embedding token cap ({settings.DAILY_EMBED_TOKEN_CAP}) reached.",
            headers={"Retry-After": "3600"},
        )
