"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  Copy,
  FilePlus2,
  Send,
  ShieldAlert,
  Sparkles,
  Tag,
} from "lucide-react";
import { api } from "@/lib/api";
import type { CopilotAssistResponse, CopilotChatResponse, CopilotTelemetry } from "@/lib/types";

interface AiCopilotPanelProps {
  ticketId: number;
  ticketReference: string;
  engineerName: string;
  onApplied?: () => void;
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  telemetry?: CopilotTelemetry;
}

function TelemetryStrip({ telemetry }: { telemetry: CopilotTelemetry }) {
  const [copiedTrace, setCopiedTrace] = useState(false);
  const piiCount = Object.values(telemetry.guardrails?.pii_redacted_input || {}).reduce(
    (acc, n) => acc + (n || 0),
    0
  );
  const cacheColor =
    telemetry.cache_status.includes("HIT")
      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
      : telemetry.cache_status.includes("BYPASSED")
      ? "bg-amber-50 text-amber-700 border-amber-200"
      : "bg-slate-100 text-slate-700 border-slate-200";

  return (
    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 text-[11px] text-slate-600">
      <span className={`px-2 py-0.5 rounded-full border font-semibold ${cacheColor}`}>
        {telemetry.cache_status}
      </span>
      {piiCount > 0 && (
        <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 font-medium">
          PII Redacted: {piiCount}
        </span>
      )}
      <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200">
        LLM: {telemetry.token_usage.total_tokens} tok · Embed: {telemetry.embedding_usage.tokens} tok
      </span>
      <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200">
        Actual: ${telemetry.cost.actual_cost_usd.toFixed(5)} · Shadow: ${telemetry.cost.shadow_cost_usd.toFixed(5)}
      </span>
      <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200">
        {telemetry.latency_ms} ms
      </span>
      {telemetry.trace_id && (
        <button
          type="button"
          onClick={() => {
            navigator.clipboard?.writeText(telemetry.trace_id).catch(() => {});
            setCopiedTrace(true);
            setTimeout(() => setCopiedTrace(false), 1500);
          }}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 hover:bg-slate-200 border border-slate-200 font-mono"
          title="Copy LangSmith trace ID"
        >
          {copiedTrace ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
          {telemetry.trace_id.slice(0, 10)}…
        </button>
      )}
    </div>
  );
}

export default function AiCopilotPanel({
  ticketId,
  ticketReference,
  engineerName,
  onApplied,
}: AiCopilotPanelProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [assist, setAssist] = useState<CopilotAssistResponse | null>(null);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [copiedDraft, setCopiedDraft] = useState(false);

  const [chatInput, setChatInput] = useState("");
  const [chatSending, setChatSending] = useState(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);

  const handleRunAssist = async () => {
    setLoading(true);
    setError(null);
    setActionStatus(null);
    try {
      const res = await api.runTicketAiAssist(ticketId);
      setAssist(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI Assist failed");
    } finally {
      setLoading(false);
    }
  };

  const handleInsertLog = async () => {
    if (!assist?.draft_update) return;
    setActionStatus(null);
    try {
      await api.addInvestigationLog(ticketId, {
        author: engineerName || "Support Engineer",
        log_type: "Initial Analysis",
        content: assist.draft_update,
      });
      setActionStatus("Inserted draft update into Investigation Log.");
      onApplied?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to insert log");
    }
  };

  const handleAddToHandover = async () => {
    if (!assist?.handover_note) return;
    setActionStatus(null);
    try {
      const shift = await api.getActiveShift();
      await api.saveHandoverDraft(shift.id, {
        handover_notes: shift.handover_notes || "",
        rows: [{ ticket_id: ticketId, shift_comments: assist.handover_note }],
      });
      setActionStatus(`Added handover note to ${shift.shift_code} draft.`);
      onApplied?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save handover draft");
    }
  };

  const handleApplyCategory = async () => {
    if (!assist?.suggested_category) return;
    setActionStatus(null);
    try {
      await api.assignTicketCluster(ticketId, assist.suggested_category);
      setActionStatus(`Applied category "${assist.suggested_category}".`);
      onApplied?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply category");
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = chatInput.trim();
    if (!q || chatSending) return;

    const history = chatMessages.map((m) => ({ role: m.role, content: m.content }));
    setChatMessages((prev) => [...prev, { role: "user", content: q }]);
    setChatInput("");
    setChatSending(true);
    setError(null);
    try {
      const res: CopilotChatResponse = await api.runTicketAiChat(ticketId, {
        question: q,
        chat_history: history,
      });
      setChatMessages((prev) => [
        ...prev,
        { role: "assistant", content: res.answer, telemetry: res.telemetry },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Copilot chat failed");
    } finally {
      setChatSending(false);
    }
  };

  return (
    <section className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-blue-50 text-blue-600">
            <Bot className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900">AI Ticket Copilot</h2>
              <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-[11px] font-medium text-amber-800">
                AI-suggested — verify before production execution
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Grounded analysis for Ticket #{ticketReference} · Session{" "}
              <span className="font-mono">ticket-{ticketReference}</span>
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleRunAssist}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 transition"
        >
          <Sparkles className="w-3.5 h-3.5" />
          {loading ? "Analyzing..." : assist ? "Re-run AI Assist" : "Run AI Assist"}
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700">
          {error}
        </div>
      )}
      {actionStatus && (
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2 text-xs text-emerald-800">
          {actionStatus}
        </div>
      )}

      {assist && (
        <div className="space-y-4">
          {assist.telemetry.guardrails?.destructive_command_warning && (
            <div className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-800 flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{assist.telemetry.guardrails.destructive_banner}</span>
            </div>
          )}

          {(assist.telemetry.guardrails?.unverified_citations?.length ?? 0) > 0 && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-800 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Unverified citation(s) flagged:{" "}
                {assist.telemetry.guardrails.unverified_citations?.join(", ")}
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-3">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5">
                <h3 className="text-xs font-semibold text-slate-700 uppercase mb-1">Summary</h3>
                <p className="text-xs text-slate-800 leading-relaxed">{assist.summary}</p>
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5">
                <h3 className="text-xs font-semibold text-slate-700 uppercase mb-1.5">
                  Likely Root Causes
                </h3>
                <ul className="list-disc pl-4 space-y-1 text-xs text-slate-800">
                  {assist.likely_root_causes.map((c, idx) => (
                    <li key={idx}>{c}</li>
                  ))}
                </ul>
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5">
                <h3 className="text-xs font-semibold text-slate-700 uppercase mb-1.5">
                  Diagnostic Steps
                </h3>
                <ol className="list-decimal pl-4 space-y-1 text-xs text-slate-800">
                  {assist.diagnostic_steps.map((s, idx) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ol>
              </div>
            </div>

            <div className="space-y-3">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-700 uppercase">Draft IFS Update</h3>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(assist.draft_update).catch(() => {});
                        setCopiedDraft(true);
                        setTimeout(() => setCopiedDraft(false), 1500);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-300 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                    >
                      {copiedDraft ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={handleInsertLog}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-semibold hover:bg-blue-700"
                    >
                      <FilePlus2 className="w-3 h-3" /> Insert to Log
                    </button>
                  </div>
                </div>
                <p className="text-xs text-slate-800 whitespace-pre-wrap leading-relaxed">
                  {assist.draft_update}
                </p>
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-700 uppercase">1-Line Handover Note</h3>
                  <button
                    type="button"
                    onClick={handleAddToHandover}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 text-[11px] font-semibold hover:bg-blue-100"
                  >
                    Add to Handover Draft
                  </button>
                </div>
                <p className="text-xs text-slate-800">{assist.handover_note}</p>
              </div>

              {assist.suggested_category && (
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[11px] font-semibold text-slate-500 uppercase">
                      Suggested Category
                    </h3>
                    <p className="text-xs font-semibold text-slate-900">{assist.suggested_category}</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleApplyCategory}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    <Tag className="w-3 h-3" /> Apply Category
                  </button>
                </div>
              )}
            </div>
          </div>

          <TelemetryStrip telemetry={assist.telemetry} />
        </div>
      )}

      {/* Follow-up Grounded Chat */}
      <div className="pt-3 border-t border-slate-200 space-y-3">
        <h3 className="text-xs font-semibold text-slate-700 uppercase">Follow-up Copilot Chat</h3>
        {chatMessages.length > 0 && (
          <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
            {chatMessages.map((msg, idx) => (
              <div
                key={idx}
                className={`rounded-xl p-3 text-xs ${
                  msg.role === "user"
                    ? "bg-blue-50 border border-blue-200 text-slate-900 ml-6"
                    : "bg-slate-50 border border-slate-200 text-slate-800 mr-6 space-y-2"
                }`}
              >
                <div className="font-semibold text-[11px] text-slate-500 uppercase mb-1">
                  {msg.role === "user" ? "Engineer" : "Copilot"}
                </div>
                <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                {msg.telemetry && <TelemetryStrip telemetry={msg.telemetry} />}
              </div>
            ))}
          </div>
        )}
        <form onSubmit={handleSendChat} className="flex gap-2">
          <input
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder="Ask a follow-up question about this ticket..."
            aria-label="Follow-up question"
            className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="submit"
            disabled={chatSending || !chatInput.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            {chatSending ? "Sending..." : "Ask"}
          </button>
        </form>
      </div>
    </section>
  );
}
