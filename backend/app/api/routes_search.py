from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.ai.retriever import HybridRetriever
from app.db.database import get_db
from app.schemas import SearchMatch

from app.security import rate_limit_dependency, require_roles

router = APIRouter(
    prefix="/api/search",
    tags=["search"],
    dependencies=[Depends(require_roles("engineer", "admin")), Depends(rate_limit_dependency("default"))],
)


@router.get("", response_model=list[SearchMatch])
def global_search(
    q: str = Query(..., min_length=1, max_length=1000),
    doc_type: str | None = Query(default=None),
    mode: str = Query(default="hybrid", pattern="^(hybrid|semantic|keyword)$"),
    top_k: int = Query(default=15, ge=1, le=40),
    db: Session = Depends(get_db),
):
    retriever = HybridRetriever()
    doc_types = [doc_type] if doc_type else None
    results = retriever.search(db, query=q.strip(), doc_types=doc_types, mode=mode, top_k=top_k)
    db.commit()
    return results
