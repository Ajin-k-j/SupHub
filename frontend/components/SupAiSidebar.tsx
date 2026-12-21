"use client";

import { useEffect, useRef, useState } from "react";
import {
  Bot,
  Check,
  Copy,
  FilePlus2,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { useAppContext } from "@/context/AppContext";
import { api } from "@/lib/api";
import type {
  AiEntityContext,
  CopilotAssistResponse,
  CopilotTelemetry,
  PipProposedAction,
} from "@/lib/types";

interface SupAiMessage {
  role: "user" | "assistant";
  content: string;
  assistData?: CopilotAssistResponse | null;
  proposedAction?: PipProposedAction | null;
  actionExecuted?: string | null;
  missingResolutions?: Array<{ ticket_id: number; reference: string; summary: string }>;
  telemetry?: CopilotTelemetry;
}

interface SupAiSidebarProps {
  open: boolean;
  onClose: () => void;
}

export default function SupAiSidebar({ open, onClose }: SupAiSidebarProps) {
  const { activeAiContext, engineerName, supAiFullscreen, setSupAiFullscreen } = useAppContext();
  const [attachedCtx, setAttachedCtx] = useState<AiEntityContext | null>(null);
  const [messages, setMessages] = useState<SupAiMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [executingIdx, setExecutingIdx] = useState<number | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setAttachedCtx(activeAiContext);
  }, [activeAiContext]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, open]);

  const suggestedPrompts =
    attachedCtx?.type === "ticket"
      ? [
          "Summarize this ticket, related tickets & next steps",
          "Check if similar old tickets are missing resolution logs",
          "Draft an IFS update for this ticket",
        ]
      : [
          "How many tickets were logged from 2026-12-01 till date?",
          "Show open tickets grouped by item/domain",
          "Help me create a new incident ticket",
          "Create a new major event / known issue",
        ];

  const handleAnalyzeAttachedTicket = async () => {
    if (!attachedCtx || attachedCtx.type !== "ticket" || !attachedCtx.id || sending) return;
    setError(null);
    setMessages((prev) => [
      ...prev,
      { role: "user", content: `Analyze Ticket #${attachedCtx.ref || attachedCtx.id}` },
    ]);
    setSending(true);
    try {
      const res = await api.runTicketAiAssist(attachedCtx.id);
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: res.summary,
          assistData: res,
          telemetry: res.telemetry,
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ticket analysis failed.");
    } finally {
      setSending(false);
    }
  };

  const sendMessage = async (textOverride?: string) => {
    const q = (textOverride ?? input).trim();
    if (!q || sending) return;
    if (!textOverride) setInput("");
    setError(null);

    const history = messages.map((m) => ({ role: m.role, content: m.content }));
    setMessages((prev) => [...prev, { role: "user", content: q }]);
    setSending(true);
    try {
      const res = await api.pipChat({
        message: q,
        chat_history: history,
        context: attachedCtx,
      });
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: res.reply,
          proposedAction: res.proposed_action,
          missingResolutions: res.missing_resolution_tickets,
          telemetry: res.telemetry,
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sup AI could not process your request.");
    } finally {
      setSending(false);
    }
  };

  const handleApproveAction = async (msgIdx: number, action: PipProposedAction) => {
    setExecutingIdx(msgIdx);
    setError(null);
    try {
      const res = await api.pipExecute({
        action_type: action.action_type,
        payload: action.payload,
        engineer_name: engineerName || "Support Engineer",
      });
      const label = res.reference
        ? `Done: ${res.status} ${res.entity} #${res.reference}`
        : `Done: ${res.status} ${res.entity} (${res.title || res.id})`;
      setMessages((prev) =>
        prev.map((m, idx) =>
          idx === msgIdx ? { ...m, proposedAction: null, actionExecuted: label } : m
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to execute action.");
    } finally {
      setExecutingIdx(null);
    }
  };

  const handleDismissAction = (msgIdx: number) => {
    setMessages((prev) =>
      prev.map((m, idx) =>
        idx === msgIdx ? { ...m, proposedAction: null, actionExecuted: "Cancelled by user." } : m
      )
    );
  };

  const handleInsertLog = async (ticketId: number, draft: string, msgIdx: number) => {
    try {
      await api.addInvestigationLog(ticketId, {
        author: engineerName || "Support Engineer",
        log_type: "Initial Analysis",
        content: draft,
      });
      setMessages((prev) =>
        prev.map((m, idx) =>
          idx === msgIdx ? { ...m, actionExecuted: "Inserted draft update into Investigation Log." } : m
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to insert log");
    }
  };

  const handleAddToHandover = async (ticketId: number, note: string, msgIdx: number) => {
    try {
      const shift = await api.getActiveShift();
      await api.saveHandoverDraft(shift.id, {
        handover_notes: shift.handover_notes || "",
        rows: [{ ticket_id: ticketId, shift_comments: note }],
      });
      setMessages((prev) =>
        prev.map((m, idx) =>
          idx === msgIdx ? { ...m, actionExecuted: `Added handover note to ${shift.shift_code} draft.` } : m
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save handover draft");
    }
  };

  const handleApplyCategory = async (ticketId: number, categoryLabel: string, msgIdx: number) => {
    try {
      await api.assignTicketCluster(ticketId, categoryLabel);
      setMessages((prev) =>
        prev.map((m, idx) =>
          idx === msgIdx ? { ...m, actionExecuted: `Applied category "${categoryLabel}".` } : m
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply category");
    }
  };

  if (!open) {
    return null;
  }

  return (
    <aside
      className={
        supAiFullscreen
          ? "fixed inset-0 z-[70] bg-white flex flex-col"
          : "w-full sm:w-[390px] xl:w-[430px] h-screen bg-white border-l border-slate-200 flex flex-col shrink-0 z-[60]"
      }
    >
      {/* Header */}
      <div className="px-4 py-3 bg-gradient-to-r from-blue-600 to-indigo-600 text-white flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-full bg-white/20 flex items-center justify-center shrink-0">
            <Bot className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold leading-tight">Sup AI</div>
            <div className="text-[10px] text-blue-100 truncate">
              Copilot · DB Queries · Actions
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setMessages([]);
              setError(null);
            }}
            title="Clear conversation"
            aria-label="Clear conversation"
            className="p-1.5 rounded-lg hover:bg-white/15 transition"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setSupAiFullscreen(!supAiFullscreen)}
            title={supAiFullscreen ? "Exit fullscreen" : "Fullscreen"}
            aria-label="Toggle fullscreen"
            className="p-1.5 rounded-lg hover:bg-white/15 transition"
          >
            {supAiFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => {
              setSupAiFullscreen(false);
              onClose();
            }}
            title="Close Sup AI"
            aria-label="Close Sup AI"
            className="p-1.5 rounded-lg hover:bg-white/15 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Attached Context Pill */}
      {attachedCtx && (
        <div className="px-4 py-2 bg-blue-50 border-b border-blue-100 flex items-center justify-between gap-2 text-xs shrink-0">
          <span className="inline-flex items-center gap-1.5 text-blue-800 font-medium truncate">
            <Sparkles className="w-3 h-3 text-blue-600 shrink-0" />
            Context:{" "}
            <strong className="truncate">
              {attachedCtx.type.toUpperCase()}{" "}
              {attachedCtx.ref ? `#${attachedCtx.ref}` : attachedCtx.label || `#${attachedCtx.id}`}
            </strong>
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {attachedCtx.type === "ticket" && attachedCtx.id && (
              <button
                type="button"
                disabled={sending}
                onClick={() => void handleAnalyzeAttachedTicket()}
                className="px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                Analyze
              </button>
            )}
            <button
              type="button"
              onClick={() => setAttachedCtx(null)}
              title="Detach context"
              aria-label="Detach context"
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white border border-blue-200 text-[10px] font-semibold text-blue-700 hover:bg-blue-100"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* Chat Stream */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/50">
        {messages.length === 0 && (
          <div className="space-y-3">
            <div className="rounded-xl bg-white border border-slate-200 p-3.5 text-xs text-slate-700 space-y-1.5">
              <p className="font-semibold text-slate-900">Sup AI</p>
              <p className="text-slate-600 leading-relaxed">
                Analyze tickets, run live DB counts/queries, log IFS Assyst resolutions, or create tickets &amp; major events with your approval.
              </p>
            </div>
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Suggested
              </p>
              <div className="flex flex-wrap gap-1.5">
                {suggestedPrompts.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => void sendMessage(p)}
                    className="text-left px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-blue-400 hover:bg-blue-50/40 text-[11px] text-slate-700 transition"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {messages.map((m, idx) => (
          <div
            key={idx}
            className={`rounded-xl p-3 text-xs space-y-2 ${
              m.role === "user"
                ? "bg-blue-600 text-white ml-8"
                : "bg-white border border-slate-200 text-slate-800 mr-2 shadow-2xs"
            }`}
          >
            {m.assistData ? (
              <div className="space-y-2.5">
                <div className="text-[10px] font-semibold uppercase text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full inline-block">
                  AI-suggested — verify before execution
                </div>
                <div>
                  <div className="font-semibold text-slate-700 text-[11px] uppercase">Summary</div>
                  <p className="text-slate-800 leading-relaxed">{m.assistData.summary}</p>
                </div>
                {m.assistData.likely_root_causes.length > 0 && (
                  <div>
                    <div className="font-semibold text-slate-700 text-[11px] uppercase">Root Causes</div>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {m.assistData.likely_root_causes.map((c, i) => (
                        <li key={i}>{c}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {m.assistData.diagnostic_steps.length > 0 && (
                  <div>
                    <div className="font-semibold text-slate-700 text-[11px] uppercase">Next Steps</div>
                    <ol className="list-decimal pl-4 space-y-0.5">
                      {m.assistData.diagnostic_steps.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ol>
                  </div>
                )}
                {m.assistData.draft_update && (
                  <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[11px] uppercase text-slate-600">Draft IFS Update</span>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(m.assistData!.draft_update).catch(() => {});
                            setCopiedIdx(idx);
                            setTimeout(() => setCopiedIdx(null), 1500);
                          }}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-white text-[10px]"
                        >
                          {copiedIdx === idx ? <Check className="w-2.5 h-2.5 text-emerald-600" /> : <Copy className="w-2.5 h-2.5" />}
                          Copy
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleInsertLog(m.assistData!.ticket_id, m.assistData!.draft_update, idx)
                          }
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] font-semibold"
                        >
                          <FilePlus2 className="w-2.5 h-2.5" /> Insert Log
                        </button>
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-700 whitespace-pre-wrap">{m.assistData.draft_update}</p>
                  </div>
                )}
                {m.assistData.handover_note && (
                  <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[11px] uppercase text-slate-600">1-Line Handover Note</span>
                      <button
                        type="button"
                        onClick={() =>
                          void handleAddToHandover(m.assistData!.ticket_id, m.assistData!.handover_note, idx)
                        }
                        className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-700 text-[10px] font-semibold hover:bg-blue-100"
                      >
                        + Handover Draft
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-700">{m.assistData.handover_note}</p>
                  </div>
                )}
                {m.assistData.suggested_category && (
                  <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-[10px] uppercase text-slate-500 block">
                        Suggested Category
                      </span>
                      <span className="text-[11px] font-semibold text-slate-900">
                        {m.assistData.suggested_category}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void handleApplyCategory(m.assistData!.ticket_id, m.assistData!.suggested_category, idx)
                      }
                      className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 text-[10px] font-semibold hover:bg-slate-100"
                    >
                      Apply
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <p className="whitespace-pre-wrap leading-relaxed">{m.content}</p>
            )}

            {m.missingResolutions && m.missingResolutions.length > 0 && (
              <div className="pt-2 border-t border-slate-100 space-y-1.5">
                <p className="text-[10px] font-semibold text-amber-700 uppercase">
                  Similar tickets missing IFS resolution:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {m.missingResolutions.map((mr) => (
                    <button
                      key={mr.ticket_id}
                      type="button"
                      onClick={() =>
                        setInput(`For ticket #${mr.reference}, the IFS Assyst resolution is: `)
                      }
                      className="px-2 py-1 rounded-lg bg-amber-50 border border-amber-200 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
                    >
                      + Log resolution for #{mr.reference}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {m.proposedAction && (
              <div className="rounded-xl bg-indigo-50 border border-indigo-200 p-3 space-y-2">
                <div className="text-[11px] font-bold text-indigo-900 uppercase">
                  Confirm: {m.proposedAction.title}
                </div>
                <p className="text-[11px] text-indigo-800">{m.proposedAction.summary}</p>
                <pre className="text-[10px] bg-white/80 rounded-lg p-2 border border-indigo-100 overflow-x-auto text-slate-700">
                  {JSON.stringify(m.proposedAction.payload, null, 2)}
                </pre>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={executingIdx === idx}
                    onClick={() => void handleApproveAction(idx, m.proposedAction!)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-[11px] font-semibold hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <Check className="w-3 h-3" />
                    {executingIdx === idx ? "Applying..." : "Approve & Execute"}
                  </button>
                  <button
                    type="button"
                    disabled={executingIdx === idx}
                    onClick={() => handleDismissAction(idx)}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {m.actionExecuted && (
              <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 text-[11px] font-medium text-emerald-800">
                {m.actionExecuted}
              </div>
            )}

            {m.telemetry && (
              <div className="pt-1 border-t border-slate-100 text-[10px] text-slate-400 flex flex-wrap gap-2">
                <span>{m.telemetry.cache_status}</span>
                <span>{m.telemetry.token_usage.total_tokens} tok</span>
                <span>${m.telemetry.cost.shadow_cost_usd.toFixed(5)} shadow</span>
                <span>{m.telemetry.latency_ms}ms</span>
              </div>
            )}
          </div>
        ))}

        {sending && (
          <div className="rounded-xl bg-white border border-slate-200 p-3 text-xs text-slate-500 mr-8 flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
            <span>Sup AI is thinking...</span>
          </div>
        )}
      </div>

      {error && (
        <div className="px-4 py-2 bg-red-50 border-t border-red-200 text-[11px] text-red-700 shrink-0">
          {error}
        </div>
      )}

      {/* Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
        className="p-3 bg-white border-t border-slate-200 flex gap-2 shrink-0"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            attachedCtx
              ? `Ask Sup AI about ${attachedCtx.ref ? `#${attachedCtx.ref}` : attachedCtx.label || attachedCtx.type}...`
              : "Ask Sup AI anything or query tickets..."
          }
          aria-label="Sup AI input"
          className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          aria-label="Send to Sup AI"
          className="p-2 rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </aside>
  );
}
