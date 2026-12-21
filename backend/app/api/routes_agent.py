from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.ai.agent import execute_confirmed_action, run_pip_chat
from app.ai.guardrails import GuardrailViolationError
from app.db.database import get_db
from app.security import CurrentUser, rate_limit_dependency, require_roles

router = APIRouter(
    prefix="/api/agent",
    tags=["pip_agent"],
    dependencies=[Depends(require_roles("engineer", "admin"))],
)


class AgentContextRef(BaseModel):
    type: str | None = Field(default=None, pattern="^(ticket|category|sop)$")
    id: int | None = None
    ref: str | None = None
    label: str | None = None


class AgentChatTurn(BaseModel):
    role: str = Field(..., pattern="^(user|assistant)$")
    content: str = Field(..., min_length=1, max_length=6000)


class AgentChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=6000)
    chat_history: list[AgentChatTurn] = Field(default_factory=list)
    context: AgentContextRef | None = None


class AgentExecuteRequest(BaseModel):
    action_type: str = Field(..., min_length=1, max_length=64)
    payload: dict = Field(default_factory=dict)
    engineer_name: str = Field(default="Support Engineer", max_length=120)


@router.post("/chat", dependencies=[Depends(rate_limit_dependency("ai"))])
def pip_chat(
    payload: AgentChatRequest,
    request: Request,
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(require_roles("engineer", "admin")),
):
    req_id = getattr(request.state, "request_id", "")
    history = [{"role": t.role, "content": t.content} for t in payload.chat_history]
    ctx = payload.context.model_dump() if payload.context else None
    try:
        return run_pip_chat(
            db,
            message=payload.message,
            chat_history=history,
            context=ctx,
            user_id=current_user.id,
            request_id=req_id,
        )
    except GuardrailViolationError as exc:
        raise HTTPException(status_code=400, detail={"code": exc.code, "message": exc.message}) from exc


@router.post("/execute", dependencies=[Depends(rate_limit_dependency("default"))])
def pip_execute_action(
    payload: AgentExecuteRequest,
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(require_roles("engineer", "admin")),
):
    try:
        return execute_confirmed_action(
            db,
            action_type=payload.action_type,
            payload=payload.payload,
            user_id=current_user.id,
            engineer_name=payload.engineer_name,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
