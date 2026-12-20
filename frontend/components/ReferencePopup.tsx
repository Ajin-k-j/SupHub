"use client";

import { useEffect, useState } from "react";
import { BookOpen, Ticket as TicketIcon, X, Zap } from "lucide-react";
import { api } from "@/lib/api";
import type { MajorEvent, SOPDoc, Ticket } from "@/lib/types";
import { RichContent } from "./RichTextEditor";

interface ReferencePopupProps {
  docType: "ticket" | "sop" | "major_event" | "task";
  sourceId: number;
  onClose: () => void;
}

export default function ReferencePopup({ docType, sourceId, onClose }: ReferencePopupProps) {
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [sop, setSop] = useState<SOPDoc | null>(null);
  const [event, setEvent] = useState<MajorEvent | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        if (docType === "ticket") {
          setTicket(await api.getTicket(sourceId));
        } else if (docType === "sop") {
          setSop(await api.getSop(sourceId));
        } else if (docType === "major_event") {
          setEvent(await api.getEvent(sourceId));
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load reference");
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [docType, sourceId]);

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/45 p-4"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 rounded-t-2xl flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            {docType === "ticket" && <TicketIcon className="w-4 h-4 text-blue-600" />}
            {docType === "sop" && <BookOpen className="w-4 h-4 text-emerald-600" />}
            {docType === "major_event" && <Zap className="w-4 h-4 text-blue-600" />}
            <span>
              {docType === "ticket" && (ticket ? `Ticket #${ticket.reference}` : "Ticket Reference")}
              {docType === "sop" && (sop ? sop.title : "SOP Reference")}
              {docType === "major_event" && (event ? event.title : "Major Event Reference")}
            </span>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-200 text-slate-500">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4 text-xs">
          {loading && <p className="text-slate-500">Loading details...</p>}
          {error && <p className="text-red-600">{error}</p>}

          {ticket && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
                <div><span className="text-slate-500 block">Status</span><strong>{ticket.status}</strong></div>
                <div><span className="text-slate-500 block">Item</span><strong>{ticket.item_name}</strong></div>
                <div><span className="text-slate-500 block">Assigned</span><strong>{ticket.assigned_user_name || "Unassigned"}</strong></div>
              </div>
              <div>
                <h4 className="font-semibold text-slate-700 mb-1">Summary</h4>
                <p className="text-sm font-medium text-slate-900">{ticket.summary}</p>
              </div>
              <div>
                <h4 className="font-semibold text-slate-700 mb-1">Description</h4>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <RichContent html={ticket.description} />
                </div>
              </div>
              {ticket.logs.length > 0 && (
                <div>
                  <h4 className="font-semibold text-slate-700 mb-1.5">Investigation Logs ({ticket.logs.length})</h4>
                  <div className="space-y-2">
                    {ticket.logs.map((lg) => (
                      <div key={lg.id} className="p-2.5 rounded-lg border border-slate-200 bg-white">
                        <div className="flex justify-between text-[11px] text-slate-500 mb-1">
                          <span className="font-semibold text-blue-700">{lg.log_type}</span>
                          <span>{lg.author} · {new Date(lg.created_at).toLocaleString()}</span>
                        </div>
                        <RichContent html={lg.content} />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {sop && (
            <div className="space-y-3">
              <div className="flex gap-3 text-slate-600">
                <span>Domain: <strong>{sop.domain_item || "General"}</strong></span>
                <span>Status: <strong>{sop.status}</strong></span>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <RichContent html={sop.content} />
              </div>
            </div>
          )}

          {event && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
                <div><span className="text-slate-500 block">Type</span><strong>{event.event_type}</strong></div>
                <div><span className="text-slate-500 block">Date</span><strong>{event.event_date}</strong></div>
                <div><span className="text-slate-500 block">Severity</span><strong>{event.severity}</strong></div>
                <div><span className="text-slate-500 block">Status</span><strong>{event.status}</strong></div>
              </div>
              <div>
                <h4 className="font-semibold text-slate-700 mb-1">Affected Item</h4>
                <p className="text-slate-900">{event.affected_item || "All"}</p>
              </div>
              <div>
                <h4 className="font-semibold text-slate-700 mb-1">Description</h4>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <RichContent html={event.description} />
                </div>
              </div>
              <div>
                <h4 className="font-semibold text-slate-700 mb-1.5">
                  Linked Tasks ({event.tasks?.length ?? 0})
                </h4>
                {!event.tasks || event.tasks.length === 0 ? (
                  <p className="text-slate-500 italic">No tasks linked to this event.</p>
                ) : (
                  <div className="space-y-2">
                    {event.tasks.map((t) => (
                      <div
                        key={t.id}
                        className="p-2.5 rounded-lg border border-slate-200 bg-white flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div
                            className={`font-semibold ${
                              t.is_completed ? "line-through text-slate-400" : "text-slate-900"
                            }`}
                          >
                            {t.title}
                          </div>
                          {t.description && (
                            <div className="text-slate-600 mt-0.5">
                              <RichContent html={t.description} />
                            </div>
                          )}
                        </div>
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold shrink-0">
                          {t.shift_scope} · {t.due_date} · {t.is_completed ? "Done" : "Pending"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
