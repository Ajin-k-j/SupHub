from datetime import date, datetime
from pydantic import BaseModel, Field


class ShiftSessionCreate(BaseModel):
    shift_code: str = Field(..., pattern="^(S1|S2|S3)$")
    shift_date: date | None = None
    engineer_name: str = Field(default="Support Engineer", min_length=1, max_length=120)


class ShiftSessionOut(BaseModel):
    id: int
    shift_code: str
    shift_date: date
    engineer_name: str
    status: str
    handover_notes: str | None
    started_at: datetime
    ended_at: datetime | None

    model_config = {"from_attributes": True}


class InvestigationLogCreate(BaseModel):
    author: str = Field(default="Support Engineer", min_length=1, max_length=120)
    log_type: str = Field(..., min_length=1, max_length=48)
    content: str = Field(..., min_length=1)


class InvestigationLogUpdate(BaseModel):
    log_type: str | None = None
    content: str | None = None


class TicketUpdate(BaseModel):
    priority: str | None = None
    item_name: str | None = None
    category: str | None = None
    status: str | None = None
    summary: str | None = None
    assigned_user_name: str | None = None
    description: str | None = None
    cluster_label: str | None = None


class InvestigationLogOut(BaseModel):
    id: int
    ticket_id: int
    shift_id: int | None
    author: str
    log_type: str
    content: str
    created_at: datetime

    model_config = {"from_attributes": True}


class TicketCreateManual(BaseModel):
    reference: str = Field(..., min_length=1, max_length=64)
    priority: str = "3 - MODERATE"
    affected_name: str = ""
    item_name: str = Field(..., min_length=1, max_length=160)
    category: str = "INCIDENT"
    status: str = "OPEN"
    summary: str = Field(..., min_length=1, max_length=500)
    svd_assigned_name: str = ""
    assigned_user_name: str = ""
    description: str = ""


class TicketCloseMissingRequest(BaseModel):
    closing_comments: str = Field(..., min_length=1)
    author: str = "Support Engineer"
    new_status: str = Field(default="CLOSED", pattern="^(CLOSED|OPEN)$")


class TicketOut(BaseModel):
    id: int
    reference: str
    date_time_logged: str
    priority: str
    affected_name: str
    item_name: str
    category: str
    status: str
    summary: str
    svd_assigned_name: str
    assigned_user_name: str
    time_at_location: str
    description: str
    source: str
    is_historical: bool
    missing_from_latest_import: bool
    closing_comments: str | None
    cluster_label: str | None
    category_pending_approval: bool = False
    created_at: datetime
    updated_at: datetime
    logs: list[InvestigationLogOut] = []

    model_config = {"from_attributes": True}


class TicketImportResult(BaseModel):
    import_id: int
    filename: str
    import_mode: str
    total_rows: int
    created_count: int
    updated_count: int
    missing_flagged_count: int
    missing_tickets: list[TicketOut] = []


class MajorEventCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=240)
    event_type: str = Field(default="Update", pattern="^(Major Event|Update|Known Issue)$")
    affected_item: str = ""
    severity: str = Field(default="MEDIUM", pattern="^(LOW|MEDIUM|HIGH|CRITICAL)$")
    status: str = Field(default="ACTIVE", pattern="^(SCHEDULED|ACTIVE|RESOLVED)$")
    event_date: date
    description: str = ""
    created_by: str = "Support Engineer"


class MajorEventUpdate(BaseModel):
    title: str | None = None
    event_type: str | None = Field(default=None, pattern="^(Major Event|Update|Known Issue)$")
    affected_item: str | None = None
    severity: str | None = Field(default=None, pattern="^(LOW|MEDIUM|HIGH|CRITICAL)$")
    status: str | None = Field(default=None, pattern="^(SCHEDULED|ACTIVE|RESOLVED)$")
    event_date: date | None = None
    description: str | None = None


class ShiftTaskOut(BaseModel):
    id: int
    title: str
    description: str
    due_date: date
    shift_scope: str
    assigned_to: str
    is_completed: bool
    completed_at: datetime | None
    major_event_id: int | None
    created_at: datetime

    model_config = {"from_attributes": True}


class MajorEventOut(BaseModel):
    id: int
    title: str
    event_type: str
    affected_item: str
    severity: str
    status: str
    event_date: date
    description: str
    created_by: str
    created_at: datetime
    updated_at: datetime
    tasks: list[ShiftTaskOut] = []

    model_config = {"from_attributes": True}


class ShiftTaskCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=240)
    description: str = ""
    due_date: date
    shift_scope: str = Field(default="ALL_DAY", pattern="^(S1|S2|S3|ALL_DAY)$")
    assigned_to: str = ""
    major_event_id: int | None = None


class ShiftTaskToggle(BaseModel):
    is_completed: bool


class ShiftTaskUpdate(BaseModel):
    title: str | None = None
    description: str | None = None
    due_date: date | None = None
    shift_scope: str | None = Field(default=None, pattern="^(S1|S2|S3|ALL_DAY)$")
    assigned_to: str | None = None
    major_event_id: int | None = None


class SOPDocCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=240)
    domain_item: str = ""
    category: str = ""
    cluster_label: str | None = None
    status: str = Field(default="PUBLISHED", pattern="^(DRAFT|PUBLISHED)$")
    content: str = Field(..., min_length=1)
    source_ticket_refs: list[str] = []


class SOPDocUpdate(BaseModel):
    title: str | None = None
    domain_item: str | None = None
    category: str | None = None
    cluster_label: str | None = None
    status: str | None = Field(default=None, pattern="^(DRAFT|PUBLISHED)$")
    content: str | None = None
    source_ticket_refs: list[str] | None = None


class SOPDocOut(BaseModel):
    id: int
    title: str
    domain_item: str
    category: str
    cluster_label: str | None
    status: str
    is_approved: bool = False
    content: str
    source_ticket_refs: str
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class SearchMatch(BaseModel):
    chunk_id: int
    doc_type: str
    source_id: int
    source_ref: str
    title: str
    domain_item: str
    snippet: str
    match_type: str
    dense_score: float
    bm25_score: float
    rrf_score: float


class TicketContextResponse(BaseModel):
    ticket_id: int
    related_events: list[SearchMatch]
    related_sops: list[SearchMatch]
    related_tickets: list[SearchMatch]


class HandoverRow(BaseModel):
    ticket_id: int
    reference: str
    is_service_task: bool
    priority: str
    item_name: str
    status: str
    assigned_user_name: str
    summary: str
    shift_comments: str
    has_comments: bool
    missing_from_latest_import: bool


class HandoverPrepareResponse(BaseModel):
    shift: ShiftSessionOut
    already_submitted: bool = False
    rows: list[HandoverRow]
    incident_count: int
    service_task_count: int
    closed_in_shift_count: int
    ho_next_shift_count: int
    missing_comment_count: int
    missing_import_count: int


class HandoverRowEdit(BaseModel):
    ticket_id: int
    status: str | None = None
    assigned_user_name: str | None = None
    summary: str | None = None
    shift_comments: str


class HandoverFinalizeRequest(BaseModel):
    handover_notes: str = ""
    rows: list[HandoverRowEdit] = []


class ClusterRenameRequest(BaseModel):
    old_label: str
    new_label: str = Field(..., min_length=1, max_length=160)


class TicketClusterAssignRequest(BaseModel):
    cluster_label: str | None = None


class CategorizeRequest(BaseModel):
    mode: str = Field(default="hybrid", pattern="^(hybrid|semantic|keyword)$")
    similarity_threshold: float = Field(default=0.70, ge=0.30, le=0.95)
    semantic_weight: float = Field(default=0.70, ge=0.0, le=1.0)
    keyword_weight: float = Field(default=0.30, ge=0.0, le=1.0)
    min_cluster_size: int = Field(default=2, ge=1, le=10)


class ClusterSummary(BaseModel):
    id: int | None = None
    cluster_label: str
    domain_item: str
    ticket_count: int
    pending_count: int = 0
    is_locked: bool = False
    is_approved: bool = False
    sample_references: list[str]
    sample_summaries: list[str]
    has_sop: bool
    sop_id: int | None = None
    sop_approved: bool = False


class CategoryCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=160)
    is_locked: bool = False
