"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Clock,
  Edit3,
  FileText,
  History,
  Maximize2,
  Minimize2,
  PlusCircle,
  Search,
  Sparkles,
  User,
  X,
  Zap,
} from "lucide-react";
import { useAppContext } from "@/context/AppContext";
import { api } from "@/lib/api";
import type { SearchMatch, SearchMode, Ticket, TicketContextResponse } from "@/lib/types";
import ReferencePopup from "./ReferencePopup";
import RichTextEditor, { RichContent } from "./RichTextEditor";
import { CardGridSkeleton, TableSkeleton } from "./Skeletons";

interface TicketDrawerProps {
  ticketId: number;
  engineerName: string;
  onClose: () => void;
  onUpdated: () => void;
  zIndexClass?: string;
}

const LOG_TYPES = [
  "Initial Analysis",
  "Email Customer",
  "Jira / Escalation",
  "Resolution",
  "Remarks",
];

function MatchBadge({ match }: { match: SearchMatch }) {
  const colorMap: Record<string, string> = {
    hybrid: "bg-indigo-50 text-indigo-700 border-indigo-200",
    semantic: "bg-emerald-50 text-emerald-700 border-emerald-200",
    keyword: "bg-amber-50 text-amber-700 border-amber-200",
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border ${
        colorMap[match.match_type] || "bg-slate-100 text-slate-700 border-slate-200"
      }`}
    >
      {match.match_type} · {(match.dense_score * 100).toFixed(0)}%
    </span>
  );
}

export default function TicketDrawer({
  ticketId,
  engineerName,
  onClose,
  onUpdated,
  zIndexClass = "z-50",
}: TicketDrawerProps) {
  const { supAiOpen, setSupAiOpen, supAiFullscreen } = useAppContext();
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [context, setContext] = useState<TicketContextResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingContext, setLoadingContext] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Ticket edit mode
  const [editingTicket, setEditingTicket] = useState(false);
  const [editSummary, setEditSummary] = useState("");
  const [editItem, setEditItem] = useState("");
  const [editPriority, setEditPriority] = useState("");
  const [editStatus, setEditStatus] = useState("");
  const [editAssignee, setEditAssignee] = useState("");
  const [editDesc, setEditDesc] = useState("");

  // Investigation logs
  const [logType, setLogType] = useState(LOG_TYPES[0]);
  const [logContent, setLogContent] = useState("");
  const [editingLogId, setEditingLogId] = useState<number | null>(null);
  const [editingLogContent, setEditingLogContent] = useState("");

  // Missing ticket resolution
  const [closingComment, setClosingComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Context search controls
  const [searchMode, setSearchMode] = useState<SearchMode>("hybrid");
  const [customQuery, setCustomQuery] = useState("");
  const [popupRef, setPopupRef] = useState<{
    docType: "ticket" | "sop" | "major_event" | "task";
    sourceId: number;
  } | null>(null);

  const loadData = async (qOverride?: string, modeOverride?: SearchMode) => {
    setLoading(true);
    setLoadingContext(true);
    setError(null);
    try {
      // Phase 1: Fetch ticket details immediately so user sees ticket & logs right away
      const t = await api.getTicket(ticketId);
      setTicket(t);
      setEditSummary(t.summary);
      setEditItem(t.item_name);
      setEditPriority(t.priority);
      setEditStatus(t.status);
      setEditAssignee(t.assigned_user_name);
      setEditDesc(t.description);
      setLoading(false);

      // Phase 2: Fetch hybrid context independently with right-pane skeleton
      const ctx = await api.getTicketContext(ticketId, {
        q: qOverride !== undefined ? qOverride : customQuery || undefined,
        mode: modeOverride ?? searchMode,
      });
      setContext(ctx);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load ticket");
    } finally {
      setLoading(false);
      setLoadingContext(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId]);

  // Live search-as-you-type (debounced 350ms)
  useEffect(() => {
    const timer = setTimeout(async () => {
      if (!ticket) return;
      const ctx = await api.getTicketContext(ticketId, {
        q: customQuery.trim() || undefined,
        mode: searchMode,
      });
      setContext(ctx);
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customQuery]);

  const handleSearchContext = async (e: React.FormEvent) => {
    e.preventDefault();
    const ctx = await api.getTicketContext(ticketId, {
      q: customQuery.trim() || undefined,
      mode: searchMode,
    });
    setContext(ctx);
  };

  const handleSaveTicketEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.updateTicket(ticketId, {
        summary: editSummary,
        item_name: editItem,
        priority: editPriority,
        status: editStatus,
        assigned_user_name: editAssignee,
        description: editDesc,
      });
      setEditingTicket(false);
      await loadData();
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update ticket");
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!logContent.trim()) return;
    setSubmitting(true);
    try {
      await api.addInvestigationLog(ticketId, {
        author: engineerName,
        log_type: logType,
        content: logContent,
      });
      setLogContent("");
      const fresh = await api.getTicket(ticketId);
      setTicket(fresh);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save log");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveLogEdit = async (logId: number) => {
    if (!editingLogContent.trim()) return;
    setSubmitting(true);
    try {
      await api.updateInvestigationLog(ticketId, logId, { content: editingLogContent });
      setEditingLogId(null);
      const fresh = await api.getTicket(ticketId);
      setTicket(fresh);
      onUpdated();
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolveMissing = async (newStatus: "CLOSED" | "OPEN") => {
    if (!closingComment.trim()) return;
    setSubmitting(true);
    try {
      await api.resolveMissingTicket(ticketId, {
        closing_comments: closingComment,
        author: engineerName,
        new_status: newStatus,
      });
      setClosingComment("");
      await loadData();
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to resolve missing ticket");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className={`fixed inset-y-0 left-0 ${
        supAiOpen && !supAiFullscreen ? "right-0 sm:right-[390px] xl:right-[430px]" : "right-0"
      } ${zIndexClass} flex justify-end bg-slate-900/30 backdrop-blur-[1px] transition-all`}
    >
      <div
        className={`${
          isFullscreen ? "w-full max-w-none" : "w-full max-w-6xl"
        } bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col transition-all`}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50 gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="px-2.5 py-1 rounded-md bg-blue-600 text-white font-mono text-sm font-semibold shrink-0">
              #{ticket?.reference ?? "..."}
            </span>
            <h2 className="text-lg font-semibold text-slate-900 truncate">
              {ticket?.summary || "Loading ticket..."}
            </h2>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setSupAiOpen(!supAiOpen)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-indigo-600 text-white text-xs font-semibold hover:opacity-95"
            >
              <Sparkles className="w-3.5 h-3.5" /> Sup AI
            </button>
            {ticket && (
              <button
                onClick={() => setEditingTicket(!editingTicket)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                <Edit3 className="w-3.5 h-3.5" /> {editingTicket ? "Cancel Edit" : "Edit Ticket"}
              </button>
            )}
            <button
              onClick={() => setIsFullscreen(!isFullscreen)}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-200 hover:text-slate-800 transition"
              title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
            <button
              onClick={onClose}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-200 hover:text-slate-800 transition"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {error && (
          <div className="mx-6 mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">
            {error}
          </div>
        )}

        {loading || !ticket ? (
          <div className="p-6">
            <TableSkeleton rows={5} cols={3} />
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            {/* Left Pane */}
            <div className="lg:col-span-7 p-6 space-y-6 overflow-y-auto">
              {ticket.missing_from_latest_import && (
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 space-y-3">
                  <div className="flex items-start gap-2.5 text-amber-900">
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold text-sm">
                        Missing from Latest IFS Import (Exception)
                      </p>
                      <p className="text-xs text-amber-800 mt-0.5">
                        This ticket was OPEN in SupHub but did not appear in the latest IFS export.
                      </p>
                    </div>
                  </div>
                  <textarea
                    value={closingComment}
                    onChange={(e) => setClosingComment(e.target.value)}
                    rows={2}
                    placeholder="Enter closing / resolving comments..."
                    className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm text-slate-900"
                  />
                  <div className="flex gap-2">
                    <button
                      disabled={submitting || !closingComment.trim()}
                      onClick={() => handleResolveMissing("CLOSED")}
                      className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-medium hover:bg-amber-700 disabled:opacity-50"
                    >
                      Save &amp; Mark Closed
                    </button>
                    <button
                      disabled={submitting || !closingComment.trim()}
                      onClick={() => handleResolveMissing("OPEN")}
                      className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-900 text-xs font-medium hover:bg-amber-100 disabled:opacity-50"
                    >
                      Save Note &amp; Keep Open
                    </button>
                  </div>
                </div>
              )}

              {editingTicket ? (
                <form
                  onSubmit={handleSaveTicketEdit}
                  className="p-4 rounded-xl border border-blue-200 bg-blue-50/40 space-y-3"
                >
                  <h3 className="text-xs font-semibold text-blue-900 uppercase">Edit Ticket Details</h3>
                  <input
                    value={editSummary}
                    onChange={(e) => setEditSummary(e.target.value)}
                    placeholder="Summary"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <input
                      value={editItem}
                      onChange={(e) => setEditItem(e.target.value)}
                      placeholder="Item Name"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      value={editPriority}
                      onChange={(e) => setEditPriority(e.target.value)}
                      placeholder="Priority"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <select
                      value={editStatus}
                      onChange={(e) => setEditStatus(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="OPEN">OPEN</option>
                      <option value="CLOSED">CLOSED</option>
                    </select>
                    <input
                      value={editAssignee}
                      onChange={(e) => setEditAssignee(e.target.value)}
                      placeholder="Assigned User"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <RichTextEditor value={editDesc} onChange={setEditDesc} minHeight="120px" />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingTicket(false)}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
                    >
                      Save Ticket Changes
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  {/* Metadata Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs">
                    <div>
                      <span className="text-slate-500 block">Status</span>
                      <span className="font-semibold text-slate-900">{ticket.status}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Priority</span>
                      <span className="font-semibold text-slate-900">{ticket.priority}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Item / Domain</span>
                      <span className="font-semibold text-slate-900">{ticket.item_name || "—"}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Category</span>
                      <span className="font-semibold text-slate-900">{ticket.category}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Assigned User</span>
                      <span className="font-semibold text-slate-900">
                        {ticket.assigned_user_name || "Unassigned"}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Logged</span>
                      <span className="font-semibold text-slate-900">{ticket.date_time_logged || "—"}</span>
                    </div>
                  </div>

                  {/* Description */}
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2 flex items-center gap-1.5">
                      <FileText className="w-4 h-4" /> Issue Description
                    </h3>
                    <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-800 max-h-60 overflow-y-auto">
                      <RichContent html={ticket.description} />
                    </div>
                  </div>

                  {/* Investigation Timeline (below Issue Description) */}
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2.5 flex items-center gap-1.5">
                      <History className="w-4 h-4 text-blue-600" /> Investigation Logs ({ticket.logs.length})
                    </h3>
                    {ticket.logs.length === 0 ? (
                      <p className="text-xs text-slate-500 italic mb-2">
                        No investigation logs recorded yet for this ticket.
                      </p>
                    ) : (
                      <div className="space-y-2.5 mb-4">
                        {ticket.logs.map((log) => (
                          <div
                            key={log.id}
                            className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2"
                          >
                            <div className="flex items-center justify-between text-xs">
                              <span className="px-2 py-0.5 rounded-md bg-blue-100 text-blue-800 font-medium">
                                {log.log_type}
                              </span>
                              <div className="text-slate-500 flex items-center gap-3">
                                <span className="inline-flex items-center gap-1">
                                  <User className="w-3 h-3" /> {log.author}
                                </span>
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="w-3 h-3" />
                                  {new Date(log.created_at).toLocaleString()}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingLogId(editingLogId === log.id ? null : log.id);
                                    setEditingLogContent(log.content);
                                  }}
                                  className="text-blue-600 hover:underline font-medium"
                                >
                                  {editingLogId === log.id ? "Cancel" : "Edit"}
                                </button>
                              </div>
                            </div>

                            {editingLogId === log.id ? (
                              <div className="space-y-2">
                                <RichTextEditor
                                  value={editingLogContent}
                                  onChange={setEditingLogContent}
                                  minHeight="80px"
                                />
                                <div className="flex justify-end">
                                  <button
                                    type="button"
                                    onClick={() => handleSaveLogEdit(log.id)}
                                    className="px-3 py-1 rounded-lg bg-blue-600 text-white text-xs font-semibold"
                                  >
                                    Update Log
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="text-sm text-slate-800">
                                <RichContent html={log.content} />
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Add Investigation Log */}
              <form
                onSubmit={handleAddLog}
                className="p-4 rounded-xl border border-slate-200 bg-white shadow-xs space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                    <PlusCircle className="w-4 h-4 text-blue-600" /> Add Investigation Log
                  </h3>
                  <select
                    value={logType}
                    onChange={(e) => setLogType(e.target.value)}
                    className="text-xs rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-slate-800"
                  >
                    {LOG_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <RichTextEditor
                  value={logContent}
                  onChange={setLogContent}
                  placeholder="Document initial analysis, customer email, Jira link, tables, or screenshots..."
                  minHeight="90px"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={submitting || !logContent.trim()}
                    className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
                  >
                    {submitting ? "Saving..." : "Add Log Entry"}
                  </button>
                </div>
              </form>
            </div>

            {/* Right Pane: Search & Matches */}
            <div className="lg:col-span-5 p-6 bg-slate-50/60 space-y-5 overflow-y-auto">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-slate-900 font-semibold text-sm">
                    <Sparkles className="w-4 h-4 text-indigo-600" />
                    Context &amp; Match Search
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11px]">
                    {(["hybrid", "semantic", "keyword"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={async () => {
                          setSearchMode(m);
                          const ctx = await api.getTicketContext(ticketId, {
                            q: customQuery.trim() || undefined,
                            mode: m,
                          });
                          setContext(ctx);
                        }}
                        className={`px-2 py-0.5 rounded-md font-medium capitalize ${
                          searchMode === m ? "bg-indigo-600 text-white" : "text-slate-600"
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>

                <form onSubmit={handleSearchContext} className="flex gap-1.5">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                    <input
                      value={customQuery}
                      onChange={(e) => setCustomQuery(e.target.value)}
                      placeholder="Custom search terms or sentence..."
                      className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700"
                  >
                    Match
                  </button>
                </form>
              </div>

              {/* Related Major Events */}
              {loadingContext ? (
                <CardGridSkeleton count={3} />
              ) : (
                <>
                  <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5 text-blue-600" /> Related Major Events / Updates
                </h4>
                {!context?.related_events.length ? (
                  <p className="text-xs text-slate-500 bg-white p-3 rounded-lg border border-slate-200">
                    No matching major events found.
                  </p>
                ) : (
                  context.related_events.map((m) => (
                    <button
                      type="button"
                      key={m.chunk_id}
                      onClick={() => setPopupRef({ docType: m.doc_type, sourceId: m.source_id })}
                      className="w-full text-left p-3 rounded-xl bg-white border border-slate-200 hover:border-blue-400 space-y-1 shadow-xs transition block"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">{m.title}</span>
                        <MatchBadge match={m} />
                      </span>
                      <span className="block text-xs text-slate-600 line-clamp-2">{m.snippet}</span>
                    </button>
                  ))
                )}
              </div>

              {/* Matching SOPs */}
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-emerald-600" /> Matching SOPs / Runbooks
                </h4>
                {!context?.related_sops.length ? (
                  <p className="text-xs text-slate-500 bg-white p-3 rounded-lg border border-slate-200">
                    No matching SOPs yet.
                  </p>
                ) : (
                  context.related_sops.map((m) => (
                    <button
                      type="button"
                      key={m.chunk_id}
                      onClick={() => setPopupRef({ docType: m.doc_type, sourceId: m.source_id })}
                      className="w-full text-left p-3 rounded-xl bg-white border border-emerald-200 hover:border-emerald-400 space-y-1 shadow-xs transition block"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">{m.title}</span>
                        <MatchBadge match={m} />
                      </span>
                      <span className="block text-xs text-slate-600 line-clamp-3">{m.snippet}</span>
                    </button>
                  ))
                )}
              </div>

              {/* Similar Tickets (including Knowledge Dump) */}
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-blue-600" /> Similar Tickets (Active &amp; Knowledge)
                </h4>
                {!context?.related_tickets.length ? (
                  <p className="text-xs text-slate-500 bg-white p-3 rounded-lg border border-slate-200">
                    No similar tickets indexed yet.
                  </p>
                ) : (
                  context.related_tickets.map((m) => (
                    <button
                      type="button"
                      key={m.chunk_id}
                      onClick={() => setPopupRef({ docType: m.doc_type, sourceId: m.source_id })}
                      className="w-full text-left p-3 rounded-xl bg-white border border-slate-200 hover:border-blue-400 space-y-1 shadow-xs transition block"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">
                          #{m.source_ref} · {m.title}
                        </span>
                        <MatchBadge match={m} />
                      </span>
                      <span className="block text-xs text-slate-600 line-clamp-2">{m.snippet}</span>
                    </button>
                  ))
                )}
              </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {popupRef && (
        <ReferencePopup
          docType={popupRef.docType}
          sourceId={popupRef.sourceId}
          onClose={() => setPopupRef(null)}
        />
      )}
    </div>
  );
}
