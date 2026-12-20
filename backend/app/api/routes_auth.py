from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.database import get_db
from app.security import (
    create_signed_session_token,
    get_optional_user,
    rate_limit_dependency,
    verify_demo_key,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


class DemoLoginRequest(BaseModel):
    access_code: str = Field(..., min_length=1, max_length=256)


@router.post("/demo-login", dependencies=[Depends(rate_limit_dependency("login"))])
def demo_login(payload: DemoLoginRequest, response: Response, db: Session = Depends(get_db)):
    settings = get_settings()
    if not settings.DEMO_ACCESS_CODE.strip():
        raise HTTPException(status_code=503, detail="DEMO_ACCESS_CODE is not configured on the server.")

    if not verify_demo_key(payload.access_code):
        raise HTTPException(status_code=401, detail="Invalid Demo Access Key.")

    token = create_signed_session_token(user_id="demo-admin", role="admin")
    response.set_cookie(
        key=settings.COOKIE_NAME,
        value=token,
        httponly=True,
        secure=settings.COOKIE_SECURE,
        samesite=settings.COOKIE_SAMESITE,
        max_age=settings.SESSION_TTL_HOURS * 3600,
        path="/",
    )
    return {"authenticated": True, "user": {"id": "demo-admin", "role": "admin", "auth_mode": "demo_cookie"}}


@router.post("/demo-logout")
def demo_logout(response: Response):
    settings = get_settings()
    response.delete_cookie(
        key=settings.COOKIE_NAME,
        httponly=True,
        secure=settings.COOKIE_SECURE,
        samesite=settings.COOKIE_SAMESITE,
        path="/",
    )
    return {"authenticated": False}


@router.get("/me")
def get_me(request: Request):
    user = get_optional_user(request)
    if user is None:
        return {"authenticated": False, "user": None}
    return {"authenticated": True, "user": user.model_dump()}
