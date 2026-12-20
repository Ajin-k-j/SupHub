"use client";

import { useEffect, useState } from "react";
import { AlertCircle, Check, ClipboardCopy, RefreshCw, Save, Sparkles, Upload, X } from "lucide-react";
import { api } from "@/lib/api";
import type { HandoverPrepareResponse, HandoverRow, ShiftSession } from "@/lib/types";
import ReferencePopup from "./ReferencePopup";
import RichTextEditor from "./RichTextEditor";

interface HandoverModalProps {
  shift: ShiftSession;
  onClose: () => void;
  onFinalized: () => void;
}

export default function HandoverModal({ shift, onClose, onFinalized }: HandoverModalProps) {
  const draftStorageKey = `suphub_ho_draft_${shift.id}`;
  const [data, setData] = useState<HandoverPrepareResponse | null>(null);
  const [editedRows, setEditedRows] = useState<Record<number, HandoverRow>>({});
  const [serverSnapshot, setServerSnapshot] = useState<Record<number, string>>({});
  const [handoverNotes, setHandoverNotes] = useState("");
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draftSavedMsg, setDraftSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inspectTicketId, setInspectTicketId] = useState<number | null>(null);
  const [confirmedFreshData, setConfirmedFreshData] = useState(false);
  const [aiDraftingId, setAiDraftingId] = useState<number | null>(null);
  const [aiBulkDrafting, setAiBulkDrafting] = useState(false);

  const handleAiDraftRow = async (ticketId: number) => {
    setAiDraftingId(ticketId);
    setError(null);
    try {
      const res = await api.runTicketAiAssist(ticketId);
      const note = res.handover_note || res.summary;
      if (note) {
        updateRowField(ticketId, "shift_comments", note);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "AI auto-comment failed");
    } finally {
      setAiDraftingId(null);
    }
  };

  const handleAiAutoFillMissing = async () => {
    const emptyRows = Object.values(editedRows).filter((r) => !r.shift_comments.trim());
    if (emptyRows.length === 0) return;
    setAiBulkDrafting(true);
    setError(null);
    try {
      for (const r of emptyRows.slice(0, 10)) {
        const res = await api.runTicketAiAssist(r.ticket_id);
        const note = res.handover_note || res.summary;
        if (note) {
          updateRowField(r.ticket_id, "shift_comments", note);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "AI bulk auto-comment failed");
    } finally {
      setAiBulkDrafting(false);
    }
  };

  const loadHandover = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.prepareHandover(shift.id);
      setData(res);
      if (res.already_submitted) {
        setConfirmedFreshData(true);
      }

      let savedDraft: {
        rows?: Record<number, Partial<HandoverRow> & { _serverComments?: string }>;
        notes?: string;
      } | null = null;
      try {
        const raw = localStorage.getItem(draftStorageKey);
        if (raw) savedDraft = JSON.parse(raw);
      } catch {
        savedDraft = null;
      }

      const map: Record<number, HandoverRow> = {};
      const serverSnap: Record<number, string> = {};
      for (const r of res.rows) {
        serverSnap[r.ticket_id] = r.shift_comments ?? "";
        const localOverride = savedDraft?.rows?.[r.ticket_id];
        const localComment = localOverride?.shift_comments;
        const serverChanged =
          localOverride?._serverComments !== undefined &&
          localOverride._serverComments !== (r.shift_comments ?? "");
        map[r.ticket_id] = {
          ...r,
          status: localOverride?.status ?? r.status,
          assigned_user_name: localOverride?.assigned_user_name ?? r.assigned_user_name,
          summary: localOverride?.summary ?? r.summary,
          shift_comments:
            !serverChanged && localComment && localComment.trim().length > 0
              ? localComment
              : (r.shift_comments ?? ""),
        };
      }
      setServerSnapshot(serverSnap);
      setEditedRows(map);
      if (savedDraft?.notes !== undefined) {
        setHandoverNotes(savedDraft.notes);
      } else if (res.shift.handover_notes) {
        setHandoverNotes(res.shift.handover_notes);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to prepare handover");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHandover();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shift.id]);

  // Auto-persist draft to localStorage on any edit so closing tab/modal never loses work
  useEffect(() => {
    if (!data) return;
    try {
      const rowsWithSnap: Record<number, HandoverRow & { _serverComments?: string }> = {};
      for (const [idStr, row] of Object.entries(editedRows)) {
        const idNum = Number(idStr);
        rowsWithSnap[idNum] = { ...row, _serverComments: serverSnapshot[idNum] ?? "" };
      }
      localStorage.setItem(
        draftStorageKey,
        JSON.stringify({ rows: rowsWithSnap, notes: handoverNotes })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [editedRows, handoverNotes, data, draftStorageKey, serverSnapshot]);

  const updateRowField = (ticketId: number, field: keyof HandoverRow, val: string) => {
    setEditedRows((prev) => ({
      ...prev,
      [ticketId]: { ...prev[ticketId], [field]: val },
    }));
  };

  const handleRefreshImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setError(null);
    try {
      await api.importIfsFile(file, "HANDOVER_REFRESH");
      await loadHandover();
    } catch (err) {
      setError(err instanceof Error ? err.message : "IFS refresh import failed");
    } finally {
      setImporting(false);
      e.target.value = "";
    }
  };

  const allRows = Object.values(editedRows);
  const incidentRows = allRows.filter((r) => !r.is_service_task);
  const serviceRows = allRows.filter((r) => r.is_service_task);
  const closedCount = allRows.filter((r) => r.status === "CLOSED").length;
  const nextShiftCount = allRows.filter((r) => r.status !== "CLOSED").length;
  const missingCommentsCount = allRows.filter((r) => !r.shift_comments.trim()).length;

  const handleCopyEmailTable = async () => {
    if (!allRows.length) return;
    const renderSection = (title: string, rows: HandoverRow[]) => {
      if (!rows.length) return "";
      const trs = rows
        .map(
          (r) => `<tr>
          <td style="border:1px solid #cbd5e1;padding:6px 10px;font-family:monospace;">${r.reference}</td>
          <td style="border:1px solid #cbd5e1;padding:6px 10px;">${r.status}</td>
          <td style="border:1px solid #cbd5e1;padding:6px 10px;">${r.assigned_user_name}</td>
          <td style="border:1px solid #cbd5e1;padding:6px 10px;">${r.summary.replace(/</g, "&lt;")}</td>
          <td style="border:1px solid #cbd5e1;padding:6px 10px;">${r.shift_comments.replace(/</g, "&lt;") || "-"}</td>
        </tr>`
        )
        .join("");
      return `<p style="margin:14px 0 6px;"><strong>${title} (${rows.length})</strong></p>
      <table style="border-collapse:collapse;width:100%;font-family:Segoe UI,Arial,sans-serif;font-size:13px;">
        <thead><tr style="background:#f1f5f9;">
          <th style="border:1px solid #cbd5e1;padding:6px 10px;text-align:left;">Ticket ID</th>
          <th style="border:1px solid #cbd5e1;padding:6px 10px;text-align:left;">Status</th>
          <th style="border:1px solid #cbd5e1;padding:6px 10px;text-align:left;">Assigned User</th>
          <th style="border:1px solid #cbd5e1;padding:6px 10px;text-align:left;">Summary</th>
          <th style="border:1px solid #cbd5e1;padding:6px 10px;text-align:left;">${shift.shift_code} Comments</th>
        </tr></thead>
        <tbody>${trs}</tbody>
      </table>`;
    };

    const sep =
      incidentRows.length > 0 && serviceRows.length > 0
        ? `<hr style="border:none;border-top:2px solid #e2e8f0;margin:18px 0;" />`
        : "";

    const summaryFooterHtml = `<div style="margin-top:16px;padding:10px 12px;background:#f8fafc;border:1px solid #cbd5e1;font-family:Segoe UI,Arial,sans-serif;font-size:12px;">
      <strong>Shift Summary Count (${shift.shift_code}):</strong> Total Tickets: <strong>${allRows.length}</strong> &nbsp;|&nbsp; Incidents: <strong>${incidentRows.length}</strong> &nbsp;|&nbsp; Service / Tasks: <strong>${serviceRows.length}</strong> &nbsp;|&nbsp; Closed in Shift: <strong>${closedCount}</strong> &nbsp;|&nbsp; HO to Next Shift: <strong>${nextShiftCount}</strong>
    </div>`;

    const html = `<div>
      <p><strong>${shift.shift_code} Shift Handover (${shift.shift_date}) — ${shift.engineer_name}</strong></p>
      ${renderSection("Incidents", incidentRows)}
      ${sep}
      ${renderSection("Service Requests & Tasks", serviceRows)}
      ${handoverNotes.trim() ? `<p style="margin-top:14px;"><strong>${shift.shift_code} Shift Notes:</strong><br/>${handoverNotes.replace(/\n/g, "<br/>")}</p>` : ""}
      ${summaryFooterHtml}
    </div>`;

    const plainText =
      allRows
        .map((r) => `${r.reference}\t${r.status}\t${r.assigned_user_name}\t${r.summary}\t[${shift.shift_code}] ${r.shift_comments}`)
        .join("\n") +
      `\n\nSummary (${shift.shift_code}): Total=${allRows.length} | Incidents=${incidentRows.length} | Service/Tasks=${serviceRows.length} | Closed=${closedCount} | HO to Next Shift=${nextShiftCount}`;

    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([plainText], { type: "text/plain" }),
        }),
      ]);
    } catch {
      await navigator.clipboard.writeText(plainText);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const handleSaveDraft = async () => {
    setSaving(true);
    setError(null);
    setDraftSavedMsg(null);
    try {
      await api.saveHandoverDraft(shift.id, {
        handover_notes: handoverNotes,
        rows: allRows.map((r) => ({
          ticket_id: r.ticket_id,
          status: r.status,
          assigned_user_name: r.assigned_user_name,
          summary: r.summary,
          shift_comments: r.shift_comments,
        })),
      });
      setDraftSavedMsg("Draft saved to server and browser storage.");
      setTimeout(() => setDraftSavedMsg(null), 3000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save draft");
    } finally {
      setSaving(false);
    }
  };

  const handleFinalize = async () => {
    if (missingCommentsCount > 0) {
      setError(`Shift comments are mandatory for every ticket (${missingCommentsCount} missing).`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.finalizeHandover(shift.id, {
        handover_notes: handoverNotes,
        rows: allRows.map((r) => ({
          ticket_id: r.ticket_id,
          status: r.status,
          assigned_user_name: r.assigned_user_name,
          summary: r.summary,
          shift_comments: r.shift_comments,
        })),
      });
      localStorage.removeItem(draftStorageKey);
      onFinalized();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to finalize handover");
    } finally {
      setSaving(false);
    }
  };

  const renderGroupTable = (title: string, rows: HandoverRow[]) => (
    <div className="space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
        {title} ({rows.length})
      </h3>
      <div className="border border-slate-200 rounded-xl overflow-hidden">
        <table className="w-full text-left border-collapse text-xs">
          <thead className="bg-slate-100 text-slate-600 font-semibold">
            <tr>
              <th className="p-2.5 border-b border-slate-200 w-24">Ticket ID</th>
              <th className="p-2.5 border-b border-slate-200 w-28">Status</th>
              <th className="p-2.5 border-b border-slate-200 w-36">Assigned User</th>
              <th className="p-2.5 border-b border-slate-200 w-56">Summary</th>
              <th className="p-2.5 border-b border-slate-200">
                {shift.shift_code} Comments <span className="text-red-500">*</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {rows.map((r) => {
              const empty = !r.shift_comments.trim();
              return (
                <tr key={r.ticket_id} className={empty ? "bg-amber-50/30" : "bg-white"}>
                  <td className="p-2.5 font-mono font-semibold align-top">
                    <button
                      type="button"
                      onClick={() => setInspectTicketId(r.ticket_id)}
                      className="text-blue-700 hover:underline"
                      title="Click to view full ticket details & logs"
                    >
                      #{r.reference}
                    </button>
                  </td>
                  <td className="p-2 align-top">
                    <select
                      value={r.status}
                      onChange={(e) => updateRowField(r.ticket_id, "status", e.target.value)}
                      className="w-full rounded border border-slate-300 bg-white px-1.5 py-1 text-xs"
                    >
                      <option value="OPEN">OPEN</option>
                      <option value="CLOSED">CLOSED</option>
                    </select>
                  </td>
                  <td className="p-2 align-top">
                    <input
                      value={r.assigned_user_name}
                      onChange={(e) => updateRowField(r.ticket_id, "assigned_user_name", e.target.value)}
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="p-2 align-top">
                    <input
                      value={r.summary}
                      onChange={(e) => updateRowField(r.ticket_id, "summary", e.target.value)}
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="p-2 align-top">
                    <div className="space-y-1">
                      <textarea
                        rows={2}
                        required
                        value={r.shift_comments}
                        onChange={(e) => updateRowField(r.ticket_id, "shift_comments", e.target.value)}
                        placeholder="Mandatory shift comment (auto-saved as draft)..."
                        className={`w-full rounded-lg border px-2.5 py-1.5 text-xs ${
                          empty ? "border-amber-400 bg-white" : "border-slate-200 bg-slate-50"
                        }`}
                      />
                      <button
                        type="button"
                        disabled={aiDraftingId === r.ticket_id || aiBulkDrafting}
                        onClick={() => handleAiDraftRow(r.ticket_id)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 text-blue-700 hover:bg-blue-100 text-[11px] font-semibold disabled:opacity-50"
                      >
                        <Sparkles className="w-3 h-3" />
                        {aiDraftingId === r.ticket_id ? "Drafting..." : "AI Auto-Comment"}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-6xl max-h-[90vh] flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50 rounded-t-2xl">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-slate-900">
                Prepare Handover — {shift.shift_code} ({shift.shift_date})
              </h2>
              {data?.already_submitted && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold">
                  HO Submitted — Editing Existing Entry
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Click any Ticket ID to inspect full details. One handover entry is maintained per shift.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!allRows.length || missingCommentsCount === 0 || aiBulkDrafting}
              onClick={handleAiAutoFillMissing}
              title="Use AI Copilot to draft 1-line handover comments for tickets missing comments"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {aiBulkDrafting ? "AI Drafting..." : `AI Auto-Fill Missing (${missingCommentsCount})`}
            </button>
            <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100">
              {importing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              {importing ? "Importing..." : "Upload Latest IFS Export"}
              <input type="file" accept=".csv,.xlsx,.xlsm" onChange={handleRefreshImport} className="hidden" />
            </label>
            <button
              onClick={handleCopyEmailTable}
              disabled={!allRows.length || missingCommentsCount > 0}
              title={
                missingCommentsCount > 0
                  ? "Add comments for all tickets before copying"
                  : "Copy formatted table to clipboard"
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <ClipboardCopy className="w-3.5 h-3.5" />}
              {copied ? "Copied Table!" : "Copy Table for Email"}
            </button>
            <button onClick={onClose} className="p-2 rounded-lg text-slate-500 hover:bg-slate-200">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="mx-6 mt-3 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
            {error}
          </div>
        )}
        {draftSavedMsg && (
          <div className="mx-6 mt-3 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium">
            {draftSavedMsg}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {!confirmedFreshData ? (
            <div className="p-6 rounded-2xl border border-blue-200 bg-blue-50/50 space-y-4 max-w-2xl mx-auto my-6">
              <h3 className="text-base font-semibold text-slate-900">
                Confirm Latest IFS Assyst Ticket Data
              </h3>
              <p className="text-xs text-slate-700 leading-relaxed">
                Before preparing the handover, please confirm that no new tickets have arrived and
                all ticket statuses are up to date. If you upload the latest IFS Assyst export,
                statuses and fields will auto-update.
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <label className="cursor-pointer inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50">
                  {importing ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5 text-blue-600" />
                  )}
                  {importing ? "Importing..." : "Import Latest IFS Export"}
                  <input
                    type="file"
                    accept=".csv,.xlsx,.xlsm"
                    onChange={async (e) => {
                      await handleRefreshImport(e);
                      setConfirmedFreshData(true);
                    }}
                    className="hidden"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setConfirmedFreshData(true)}
                  className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
                >
                  Same as Before — Proceed
                </button>
              </div>
            </div>
          ) : loading || !data ? (
            <div className="text-sm text-slate-500">Loading handover summary...</div>
          ) : (
            <>
              <div className="flex flex-wrap gap-2.5 text-xs">
                <span className="px-3 py-1.5 rounded-lg bg-blue-50 text-blue-800 font-semibold">
                  Incidents: {incidentRows.length}
                </span>
                <span className="px-3 py-1.5 rounded-lg bg-indigo-50 text-indigo-800 font-semibold">
                  Service / Tasks: {serviceRows.length}
                </span>
                <span className="px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 font-semibold">
                  Closed in Shift: {closedCount}
                </span>
                <span className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-800 font-semibold">
                  HO to Next Shift: {nextShiftCount}
                </span>
                {missingCommentsCount > 0 && (
                  <span className="px-3 py-1.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 font-semibold inline-flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5" />
                    {missingCommentsCount} mandatory comment(s) missing
                  </span>
                )}
              </div>

              {incidentRows.length > 0 && renderGroupTable("Incidents", incidentRows)}
              {serviceRows.length > 0 && renderGroupTable("Service Requests & Tasks (T / S)", serviceRows)}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Additional Shift Handover Notes (Optional)
                </label>
                <RichTextEditor
                  value={handoverNotes}
                  onChange={setHandoverNotes}
                  placeholder="General shift notes, escalations, deployments, tables, or screenshots..."
                  minHeight="90px"
                />
              </div>
            </>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 rounded-b-2xl flex justify-between items-center gap-2">
          <button
            type="button"
            disabled={saving || !data}
            onClick={handleSaveDraft}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" /> Save Draft
          </button>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Close
            </button>
            <button
              disabled={saving || !data || missingCommentsCount > 0}
              onClick={handleFinalize}
              className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
            >
              {saving
                ? "Saving..."
                : data?.already_submitted
                  ? `Update ${shift.shift_code} Handover Comments`
                  : `Save ${shift.shift_code} Comments & Complete HO`}
            </button>
          </div>
        </div>
      </div>

      {inspectTicketId !== null && (
        <ReferencePopup
          docType="ticket"
          sourceId={inspectTicketId}
          onClose={() => setInspectTicketId(null)}
        />
      )}
    </div>
  );
}
