export interface ShiftSession {
  id: number;
  shift_code: "S1" | "S2" | "S3";
  shift_date: string;
  engineer_name: string;
  status: "ACTIVE" | "HANDED_OVER";
  handover_notes: string | null;
  started_at: string;
  ended_at: string | null;
}

export interface InvestigationLog {
  id: number;
  ticket_id: number;
  shift_id: number | null;
  author: string;
  log_type: string;
  content: string;
  created_at: string;
}

export interface Ticket {
  id: number;
  reference: string;
  date_time_logged: string;
  priority: string;
  affected_name: string;
  item_name: string;
  category: string;
  status: string;
  summary: string;
  svd_assigned_name: string;
  assigned_user_name: string;
  time_at_location: string;
  description: string;
  source: string;
  is_historical: boolean;
  missing_from_latest_import: boolean;
  closing_comments: string | null;
  cluster_label: string | null;
  category_pending_approval?: boolean;
  created_at: string;
  updated_at: string;
  logs: InvestigationLog[];
}

export interface TicketImportResult {
  import_id: number;
  filename: string;
  import_mode: string;
  total_rows: number;
  created_count: number;
  updated_count: number;
  missing_flagged_count: number;
  missing_tickets: Ticket[];
}

export interface SearchMatch {
  chunk_id: number;
  doc_type: "ticket" | "major_event" | "sop" | "task";
  source_id: number;
  source_ref: string;
  title: string;
  domain_item: string;
  snippet: string;
  match_type: "hybrid" | "semantic" | "keyword";
  dense_score: number;
  bm25_score: number;
  rrf_score: number;
}

export interface TicketContextResponse {
  ticket_id: number;
  related_events: SearchMatch[];
  related_sops: SearchMatch[];
  related_tickets: SearchMatch[];
}

export interface ShiftTask {
  id: number;
  title: string;
  description: string;
  due_date: string;
  shift_scope: "S1" | "S2" | "S3" | "ALL_DAY";
  assigned_to: string;
  is_completed: boolean;
  completed_at: string | null;
  major_event_id: number | null;
  created_at: string;
}

export interface MajorEvent {
  id: number;
  title: string;
  event_type: "Major Event" | "Update" | "Known Issue";
  affected_item: string;
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  status: "SCHEDULED" | "ACTIVE" | "RESOLVED";
  event_date: string;
  description: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  tasks: ShiftTask[];
}

export interface SOPDoc {
  id: number;
  title: string;
  domain_item: string;
  category: string;
  cluster_label: string | null;
  status: "DRAFT" | "PUBLISHED";
  is_approved: boolean;
  content: string;
  source_ticket_refs: string;
  created_at: string;
  updated_at: string;
}

export interface ClusterSummary {
  id: number | null;
  cluster_label: string;
  domain_item: string;
  ticket_count: number;
  pending_count: number;
  is_locked: boolean;
  is_approved: boolean;
  sample_references: string[];
  sample_summaries: string[];
  has_sop: boolean;
  sop_id: number | null;
  sop_approved: boolean;
}

export interface HandoverRow {
  ticket_id: number;
  reference: string;
  is_service_task: boolean;
  priority: string;
  item_name: string;
  status: string;
  assigned_user_name: string;
  summary: string;
  shift_comments: string;
  has_comments: boolean;
  missing_from_latest_import: boolean;
}

export interface HandoverPrepareResponse {
  shift: ShiftSession;
  already_submitted: boolean;
  rows: HandoverRow[];
  incident_count: number;
  service_task_count: number;
  closed_in_shift_count: number;
  ho_next_shift_count: number;
  missing_comment_count: number;
  missing_import_count: number;
}

export type SearchMode = "hybrid" | "semantic" | "keyword";

export interface AuthUser {
  id: string;
  role: string;
  auth_mode: string;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: AuthUser | null;
}

export interface CopilotSource {
  doc_type: string;
  source_id: number;
  ref: string;
  title: string;
}

export interface CopilotTelemetry {
  cache_status: string;
  cache_similarity: number;
  guardrails: {
    pii_redacted_input?: Record<string, number>;
    pii_redacted_output?: number;
    destructive_command_warning?: boolean;
    destructive_banner?: string | null;
    unverified_citations?: string[];
  };
  token_usage: {
    prompt_tokens: number;
    cached_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    is_estimated: boolean;
  };
  embedding_usage: {
    tokens: number;
  };
  cost: {
    actual_cost_usd: number;
    shadow_cost_usd: number;
  };
  latency_ms: number;
  trace_id: string;
  session_id: string;
}

export interface CopilotAssistResponse {
  ticket_id: number;
  reference: string;
  summary: string;
  likely_root_causes: string[];
  diagnostic_steps: string[];
  draft_update: string;
  handover_note: string;
  suggested_category: string;
  sources: CopilotSource[];
  telemetry: CopilotTelemetry;
}

export interface CopilotChatResponse {
  ticket_id: number;
  reference: string;
  answer: string;
  sources: CopilotSource[];
  telemetry: CopilotTelemetry;
}

export interface CostMetricsResponse {
  total_events: number;
  ai_requests: number;
  cache_hit_rate: number;
  is_estimated_count: number;
  llm: {
    prompt_tokens: number;
    cached_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    actual_cost_usd: number;
    shadow_cost_usd: number;
  };
  embedding: {
    query_tokens: number;
    ingestion_tokens: number;
    total_tokens: number;
    actual_cost_usd: number;
    shadow_cost_usd: number;
  };
  totals: {
    actual_cost_usd: number;
    shadow_cost_usd: number;
  };
  latency_ms: {
    avg: number;
    p50: number;
    p95: number;
  };
  outcomes: Record<string, number>;
  multiturn_vs_standalone: {
    multiturn: { count: number; tokens: number; actual_usd: number; shadow_usd: number };
    standalone: { count: number; tokens: number; actual_usd: number; shadow_usd: number };
  };
  daily_caps: {
    llm_calls_used: number;
    llm_calls_cap: number;
    embed_tokens_used: number;
    embed_tokens_cap: number;
  };
  by_model?: Record<
    string,
    {
      prompt_tokens: number;
      cached_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      actual_cost_usd: number;
      shadow_cost_usd: number;
      calls: number;
    }
  >;
  active_models?: {
    llm_model: string;
    embedding_model: string;
  };
  projected_per_1k_requests: {
    baseline_0_cache: { actual_usd: number; shadow_usd: number };
    observed_blended: { actual_usd: number; shadow_usd: number };
    scenarios: Record<string, { actual_usd: number; shadow_usd: number }>;
  };
}

export interface ModelPricingItem {
  id: number;
  provider: string;
  model_id: string;
  model_type: "llm" | "embedding";
  is_free_tier: boolean;
  actual_input_per_1m_usd: number;
  actual_cached_input_per_1m_usd: number;
  actual_output_per_1m_usd: number;
  reference_input_per_1m_usd: number;
  reference_cached_input_per_1m_usd: number;
  reference_output_per_1m_usd: number;
  updated_at: string;
}

export interface CacheStatsResponse {
  total_entries: number;
  active_entries: number;
  total_cache_hits: number;
}

export interface PagedTicketsResponse {
  items: Ticket[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  available_items: string[];
}

export interface GuardrailsStatsResponse {
  runtime_counters: Record<string, number>;
  persisted_blocked_requests: number;
}

export interface AiEntityContext {
  type: "ticket" | "category" | "sop";
  id?: number;
  ref?: string;
  label?: string;
}

export interface PipProposedAction {
  action_type: "create_ticket" | "update_ticket" | "add_investigation_log" | "create_event" | "update_event";
  title: string;
  summary: string;
  payload: Record<string, unknown>;
}

export interface PipChatResponse {
  agent_name: string;
  reply: string;
  proposed_action: PipProposedAction | null;
  query_result: Record<string, unknown> | null;
  missing_resolution_tickets: Array<{ ticket_id: number; reference: string; summary: string }>;
  telemetry: CopilotTelemetry;
}
