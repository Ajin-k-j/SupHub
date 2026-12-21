import type {
  AiEntityContext,
  AuthMeResponse,
  CacheStatsResponse,
  ClusterSummary,
  CopilotAssistResponse,
  CopilotChatResponse,
  CostMetricsResponse,
  GuardrailsStatsResponse,
  HandoverPrepareResponse,
  InvestigationLog,
  MajorEvent,
  ModelPricingItem,
  PagedTicketsResponse,
  PipChatResponse,
  SearchMatch,
  SearchMode,
  ShiftSession,
  ShiftTask,
  SOPDoc,
  Ticket,
  TicketContextResponse,
  TicketImportResult,
} from "./types";

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || "").replace(/\/$/, "");

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
  });
  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined" && !path.startsWith("/api/auth/demo-login")) {
      window.dispatchEvent(new CustomEvent("suphub:unauthorized"));
    }
    let detailMsg = `Request failed (${res.status})`;
    try {
      const err = await res.json();
      if (typeof err.detail === "string") {
        detailMsg = err.detail;
      } else if (err.detail?.message) {
        detailMsg = err.detail.message;
      }
    } catch {
      // ignore non-JSON errors
    }
    throw new ApiError(detailMsg, res.status);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getActiveShift: () => request<ShiftSession>("/api/shifts/active"),
  listShifts: () => request<ShiftSession[]>("/api/shifts"),
  startShift: (payload: { shift_code: "S1" | "S2" | "S3"; engineer_name: string }) =>
    request<ShiftSession>("/api/shifts/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  listTickets: (params?: { is_historical?: boolean; status?: string; missing_only?: boolean; q?: string }) => {
    const sp = new URLSearchParams();
    if (params?.is_historical !== undefined) sp.set("is_historical", String(params.is_historical));
    if (params?.status) sp.set("status", params.status);
    if (params?.missing_only) sp.set("missing_only", "true");
    if (params?.q) sp.set("q", params.q);
    const qs = sp.toString();
    return request<Ticket[]>(`/api/tickets${qs ? `?${qs}` : ""}`);
  },

  listTicketsPaged: (params?: {
    page?: number;
    page_size?: number;
    status?: string;
    ticket_type?: string;
    item_name?: string;
    source?: string;
    q?: string;
  }) => {
    const sp = new URLSearchParams();
    if (params?.page) sp.set("page", String(params.page));
    if (params?.page_size) sp.set("page_size", String(params.page_size));
    if (params?.status && params.status !== "ALL") sp.set("status", params.status);
    if (params?.ticket_type && params.ticket_type !== "ALL") sp.set("ticket_type", params.ticket_type);
    if (params?.item_name && params.item_name !== "ALL") sp.set("item_name", params.item_name);
    if (params?.source && params.source !== "ALL") sp.set("source", params.source);
    if (params?.q?.trim()) sp.set("q", params.q.trim());
    const qs = sp.toString();
    return request<PagedTicketsResponse>(`/api/tickets/paged${qs ? `?${qs}` : ""}`);
  },

  importIfsFile: (file: File, importMode: "SHIFT_START" | "HANDOVER_REFRESH" | "HISTORICAL_DUMP") => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("import_mode", importMode);
    return request<TicketImportResult>("/api/tickets/import", {
      method: "POST",
      body: fd,
    });
  },

  parseIfsFile: (file: File, importMode: "SHIFT_START" | "HANDOVER_REFRESH" | "HISTORICAL_DUMP") => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("import_mode", importMode);
    return request<{
      filename: string;
      total_rows: number;
      rows: Array<Record<string, string>>;
    }>("/api/tickets/import/parse", {
      method: "POST",
      body: fd,
    });
  },

  importIfsBatch: (payload: {
    filename: string;
    import_mode: "SHIFT_START" | "HANDOVER_REFRESH" | "HISTORICAL_DUMP";
    rows: Array<Record<string, string>>;
    record_history?: boolean;
    total_rows_overall?: number;
  }) =>
    request<{ created_count: number; updated_count: number; indexed_count: number }>(
      "/api/tickets/import/batch",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    ),

  aiSuggestCategoryName: (cluster_label: string) =>
    request<{ old_label: string; suggested_label: string }>("/api/sops/categories/ai-suggest-name", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cluster_label }),
    }),

  aiDraftSop: (cluster_label: string) =>
    request<{
      title: string;
      domain_item: string;
      cluster_label: string;
      content: string;
      source_ticket_refs: string[];
    }>("/api/sops/ai-draft", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cluster_label }),
    }),

  createManualTicket: (payload: {
    reference: string;
    priority: string;
    item_name: string;
    category: string;
    summary: string;
    assigned_user_name: string;
    description: string;
  }) =>
    request<Ticket>("/api/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, status: "OPEN" }),
    }),

  getTicket: (id: number) => request<Ticket>(`/api/tickets/${id}`),
  getTicketByRef: (ref: string) =>
    request<Ticket>(`/api/tickets/by-ref/${encodeURIComponent(ref)}`),
  clearShiftActiveTickets: () =>
    request<{ deleted_tickets: number; archived_tickets: number }>("/api/tickets/shift-active", {
      method: "DELETE",
    }),
  clearAllTickets: () =>
    request<{ deleted_tickets: number }>("/api/tickets/all", { method: "DELETE" }),

  updateTicket: (
    id: number,
    payload: Partial<{
      priority: string;
      item_name: string;
      category: string;
      status: string;
      summary: string;
      assigned_user_name: string;
      description: string;
    }>
  ) =>
    request<Ticket>(`/api/tickets/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  addInvestigationLog: (ticketId: number, payload: { author: string; log_type: string; content: string }) =>
    request<InvestigationLog>(`/api/tickets/${ticketId}/logs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  updateInvestigationLog: (
    ticketId: number,
    logId: number,
    payload: { log_type?: string; content?: string }
  ) =>
    request<InvestigationLog>(`/api/tickets/${ticketId}/logs/${logId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  resolveMissingTicket: (
    ticketId: number,
    payload: { closing_comments: string; author: string; new_status: "CLOSED" | "OPEN" }
  ) =>
    request<Ticket>(`/api/tickets/${ticketId}/resolve-missing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  getTicketContext: (ticketId: number, opts?: { q?: string; mode?: SearchMode }) => {
    const sp = new URLSearchParams();
    if (opts?.q) sp.set("q", opts.q);
    if (opts?.mode) sp.set("mode", opts.mode);
    const qs = sp.toString();
    return request<TicketContextResponse>(`/api/tickets/${ticketId}/context${qs ? `?${qs}` : ""}`);
  },

  prepareHandover: (shiftId: number) =>
    request<HandoverPrepareResponse>(`/api/shifts/${shiftId}/handover/prepare`),

  finalizeHandover: (
    shiftId: number,
    payload: {
      handover_notes: string;
      rows: Array<{
        ticket_id: number;
        status?: string;
        assigned_user_name?: string;
        summary?: string;
        shift_comments: string;
      }>;
    }
  ) =>
    request<ShiftSession>(`/api/shifts/${shiftId}/handover/finalize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  saveHandoverDraft: (
    shiftId: number,
    payload: {
      handover_notes: string;
      rows: Array<{
        ticket_id: number;
        status?: string;
        assigned_user_name?: string;
        summary?: string;
        shift_comments: string;
      }>;
    }
  ) =>
    request<ShiftSession>(`/api/shifts/${shiftId}/handover/draft`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  listEvents: () => request<MajorEvent[]>("/api/events"),
  getEvent: (id: number) => request<MajorEvent>(`/api/events/${id}`),
  createEvent: (payload: {
    title: string;
    event_type: "Major Event" | "Update" | "Known Issue";
    affected_item: string;
    severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
    status: "SCHEDULED" | "ACTIVE" | "RESOLVED";
    event_date: string;
    description: string;
    created_by: string;
  }) =>
    request<MajorEvent>("/api/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  updateEvent: (
    id: number,
    payload: Partial<{
      title: string;
      event_type: "Major Event" | "Update" | "Known Issue";
      affected_item: string;
      severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
      status: "SCHEDULED" | "ACTIVE" | "RESOLVED";
      event_date: string;
      description: string;
    }>
  ) =>
    request<MajorEvent>(`/api/events/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  deleteEvent: (id: number) => request<{ deleted: boolean }>(`/api/events/${id}`, { method: "DELETE" }),

  listTasks: (params?: { due_date?: string; pending_only?: boolean }) => {
    const sp = new URLSearchParams();
    if (params?.due_date) sp.set("due_date", params.due_date);
    if (params?.pending_only) sp.set("pending_only", "true");
    const qs = sp.toString();
    return request<ShiftTask[]>(`/api/events/tasks${qs ? `?${qs}` : ""}`);
  },
  createTask: (payload: {
    title: string;
    description: string;
    due_date: string;
    shift_scope: "S1" | "S2" | "S3" | "ALL_DAY";
    assigned_to: string;
    major_event_id: number | null;
  }) =>
    request<ShiftTask>("/api/events/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  updateTask: (
    taskId: number,
    payload: Partial<{
      title: string;
      description: string;
      due_date: string;
      shift_scope: "S1" | "S2" | "S3" | "ALL_DAY";
      assigned_to: string;
      major_event_id: number | null;
    }>
  ) =>
    request<ShiftTask>(`/api/events/tasks/${taskId}/edit`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  toggleTask: (taskId: number, is_completed: boolean) =>
    request<ShiftTask>(`/api/events/tasks/${taskId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_completed }),
    }),

  runClustering: (params?: {
    mode: SearchMode;
    similarity_threshold: number;
    semantic_weight: number;
    keyword_weight: number;
    min_cluster_size: number;
  }) =>
    request<ClusterSummary[]>("/api/sops/cluster", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        params ?? {
          mode: "hybrid",
          similarity_threshold: 0.7,
          semantic_weight: 0.7,
          keyword_weight: 0.3,
          min_cluster_size: 2,
        }
      ),
    }),
  listClusters: () => request<ClusterSummary[]>("/api/sops/clusters"),
  getKnowledgeStats: () =>
    request<{
      total_tickets: number;
      closed_tickets: number;
      closed_incidents: number;
      uncategorized_closed_incidents: number;
      open_tickets: number;
    }>("/api/sops/stats"),
  getUncategorizedTickets: () => request<Ticket[]>("/api/sops/uncategorized"),
  getClusterTickets: (clusterLabel: string) =>
    request<Ticket[]>(`/api/sops/clusters/tickets?cluster_label=${encodeURIComponent(clusterLabel)}`),
  renameCluster: (oldLabel: string, newLabel: string) =>
    request<{ old_label: string; new_label: string; updated_tickets: number }>(
      "/api/sops/clusters/rename",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ old_label: oldLabel, new_label: newLabel }),
      }
    ),
  assignTicketCluster: (ticketId: number, clusterLabel: string | null) =>
    request<Ticket>(`/api/sops/tickets/${ticketId}/cluster`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cluster_label: clusterLabel }),
    }),
  createCategory: (name: string, is_locked = false) =>
    request<ClusterSummary>("/api/sops/categories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, is_locked }),
    }),
  getCategoryById: (id: number) => request<ClusterSummary>(`/api/sops/categories/${id}`),
  getCategoryTicketsById: (id: number) =>
    request<Ticket[]>(`/api/sops/categories/${id}/tickets`),
  approveCategory: (clusterLabel: string) =>
    request<{ cluster_label: string; is_locked: boolean; is_approved: boolean }>(
      `/api/sops/categories/approve?cluster_label=${encodeURIComponent(clusterLabel)}`,
      { method: "PATCH" }
    ),
  deleteCategory: (clusterLabel: string) =>
    request<{ deleted: boolean; unlinked_tickets: number }>(
      `/api/sops/categories?cluster_label=${encodeURIComponent(clusterLabel)}`,
      { method: "DELETE" }
    ),
  approveTicketInCategory: (ticketId: number) =>
    request<Ticket>(`/api/sops/tickets/${ticketId}/approve-category`, { method: "PATCH" }),
  approveSop: (sopId: number) =>
    request<SOPDoc>(`/api/sops/${sopId}/approve`, { method: "PATCH" }),
  deleteSop: (sopId: number) =>
    request<{ deleted: boolean }>(`/api/sops/${sopId}`, { method: "DELETE" }),

  listSops: () => request<SOPDoc[]>("/api/sops"),
  getSop: (id: number) => request<SOPDoc>(`/api/sops/${id}`),
  createSop: (payload: {
    title: string;
    domain_item: string;
    category: string;
    cluster_label: string | null;
    status: "DRAFT" | "PUBLISHED";
    content: string;
    source_ticket_refs: string[];
  }) =>
    request<SOPDoc>("/api/sops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  updateSop: (
    id: number,
    payload: Partial<{
      title: string;
      domain_item: string;
      category: string;
      cluster_label: string;
      status: "DRAFT" | "PUBLISHED";
      content: string;
      source_ticket_refs: string[];
    }>
  ) =>
    request<SOPDoc>(`/api/sops/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  globalSearch: (q: string, mode: SearchMode = "hybrid", docType?: string) => {
    const sp = new URLSearchParams({ q, mode });
    if (docType) sp.set("doc_type", docType);
    return request<SearchMatch[]>(`/api/search?${sp.toString()}`);
  },

  authMe: () => request<AuthMeResponse>("/api/auth/me"),
  demoLogin: (access_code: string) =>
    request<AuthMeResponse>("/api/auth/demo-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ access_code }),
    }),
  demoLogout: () =>
    request<{ authenticated: boolean }>("/api/auth/demo-logout", {
      method: "POST",
    }),

  runTicketAiAssist: (ticketId: number) =>
    request<CopilotAssistResponse>(`/api/tickets/${ticketId}/ai-assist`, {
      method: "POST",
    }),
  runTicketAiChat: (
    ticketId: number,
    payload: { question: string; chat_history: Array<{ role: "user" | "assistant"; content: string }> }
  ) =>
    request<CopilotChatResponse>(`/api/tickets/${ticketId}/ai-assist/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  getCostMetrics: () => request<CostMetricsResponse>("/api/metrics/cost"),
  resetCostMetrics: () => request<{ deleted_usage_logs: number }>("/api/metrics/cost", { method: "DELETE" }),
  listPricing: () => request<ModelPricingItem[]>("/api/metrics/pricing"),
  updatePricing: (
    modelId: string,
    payload: Partial<{
      is_free_tier: boolean;
      actual_input_per_1m_usd: number;
      actual_cached_input_per_1m_usd: number;
      actual_output_per_1m_usd: number;
      reference_input_per_1m_usd: number;
      reference_cached_input_per_1m_usd: number;
      reference_output_per_1m_usd: number;
    }>
  ) =>
    request<ModelPricingItem>(`/api/metrics/pricing/${modelId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  getCacheStats: () => request<CacheStatsResponse>("/api/metrics/cache"),
  clearCache: () => request<{ deleted_cache_entries: number }>("/api/metrics/cache", { method: "DELETE" }),
  getGuardrailsStats: () => request<GuardrailsStatsResponse>("/api/metrics/guardrails"),

  pipChat: (payload: {
    message: string;
    chat_history: Array<{ role: "user" | "assistant"; content: string }>;
    context: AiEntityContext | null;
  }) =>
    request<PipChatResponse>("/api/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  pipExecute: (payload: {
    action_type: string;
    payload: Record<string, unknown>;
    engineer_name: string;
  }) =>
    request<{ status: string; entity: string; id?: number; reference?: string; title?: string }>(
      "/api/agent/execute",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    ),
};
