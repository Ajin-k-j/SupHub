"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ClipboardList,
  Plus,
  Search,
  Square,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import HandoverModal from "@/components/HandoverModal";
import ReferencePopup from "@/components/ReferencePopup";
import RichTextEditor from "@/components/RichTextEditor";
import { TableSkeleton } from "@/components/Skeletons";
import TaskCompleteConfirmModal from "@/components/TaskCompleteConfirmModal";
import TicketDrawer from "@/components/TicketDrawer";
import { useAppContext } from "@/context/AppContext";
import { api } from "@/lib/api";
import type { MajorEvent, ShiftTask, Ticket } from "@/lib/types";

function isServiceOrTask(reference: string): boolean {
  const ref = (reference || "").trim().toUpperCase();
  return ref.startsWith("T") || ref.startsWith("S");
}

export default function ShiftHomePage() {
  const router = useRouter();
  const { shift, engineerName, setActiveAiContext } = useAppContext();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loadingHome, setLoadingHome] = useState(true);
  const [events, setEvents] = useState<MajorEvent[]>([]);
  const [pendingTasks, setPendingTasks] = useState<ShiftTask[]>([]);
  const [todayStr, setTodayStr] = useState("");
  const [searchFilter, setSearchFilter] = useState("");
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);
  const [showHandover, setShowHandover] = useState(false);
  const [showNewTicket, setShowNewTicket] = useState(false);
  const [showClearShiftModal, setShowClearShiftModal] = useState(false);
  const [clearingShift, setClearingShift] = useState(false);
  const [confirmCompleteTask, setConfirmCompleteTask] = useState<ShiftTask | null>(null);

  const [importing, setImporting] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [newRef, setNewRef] = useState("");
  const [newItem, setNewItem] = useState("H-D.com eCommerce");
  const [newPriority, setNewPriority] = useState("3 - MODERATE");
  const [newSummary, setNewSummary] = useState("");
  const [newDesc, setNewDesc] = useState("");

  const [popupRef, setPopupRef] = useState<{
    docType: "ticket" | "sop" | "major_event" | "task";
    sourceId: number;
  } | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoadingHome(true);
    try {
      const [activeTickets, allEvents, tasks] = await Promise.all([
        api.listTickets({ is_historical: false }),
        api.listEvents(),
        api.listTasks({ pending_only: true }),
      ]);
      setTickets(activeTickets);
      setEvents(allEvents);
      setPendingTasks(tasks);
    } catch (e) {
      setBannerError(e instanceof Error ? e.message : "Failed to connect to SupHub backend");
    } finally {
      setLoadingHome(false);
    }
  }, []);

  useEffect(() => {
    setTodayStr(new Date().toISOString().slice(0, 10));
    loadDashboard();
  }, [loadDashboard, shift?.id]);

  const handleShiftImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setBannerError(null);
    setBannerMsg(null);
    try {
      const res = await api.importIfsFile(file, "SHIFT_START");
      setBannerMsg(
        `IFS Import complete: ${res.created_count} new, ${res.updated_count} updated` +
          (res.missing_flagged_count > 0
            ? `, ${res.missing_flagged_count} open ticket(s) missing from export.`
            : ".")
      );
      await loadDashboard();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "IFS Import failed");
    } finally {
      setImporting(false);
      e.target.value = "";
    }
  };

  const handleCreateManualTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setBannerError(null);
    try {
      const created = await api.createManualTicket({
        reference: newRef,
        priority: newPriority,
        item_name: newItem,
        category: "INCIDENT",
        summary: newSummary,
        assigned_user_name: engineerName,
        description: newDesc,
      });
      setShowNewTicket(false);
      setNewRef("");
      setNewSummary("");
      setNewDesc("");
      setTickets((prev) => [created, ...prev]);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Failed to create ticket");
    }
  };

  const upcomingEvents = events
    .filter((ev) => ev.status !== "RESOLVED" && (!todayStr || ev.event_date >= todayStr))
    .sort((a, b) => a.event_date.localeCompare(b.event_date));

  const missingTickets = tickets.filter((t) => t.missing_from_latest_import);
  const openTickets = tickets.filter((t) => t.status === "OPEN");
  const filteredTickets = tickets.filter((t) => {
    if (!searchFilter.trim()) return true;
    const q = searchFilter.toLowerCase();
    return (
      t.reference.toLowerCase().includes(q) ||
      t.summary.toLowerCase().includes(q) ||
      t.item_name.toLowerCase().includes(q) ||
      t.assigned_user_name.toLowerCase().includes(q)
    );
  });

  useEffect(() => {
    const onPopState = () => {
      if (window.location.pathname === "/") {
        setSelectedTicketId(null);
        setActiveAiContext(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [setActiveAiContext]);

  const openTicketInPlace = (t: Ticket) => {
    setSelectedTicketId(t.id);
    setActiveAiContext({ type: "ticket", id: t.id, ref: t.reference, label: t.summary });
    window.history.pushState(null, "", `/tickets/${encodeURIComponent(t.reference)}`);
  };

  const closeTicketInPlace = () => {
    setSelectedTicketId(null);
    setActiveAiContext(null);
    if (window.location.pathname !== "/") {
      window.history.pushState(null, "", "/");
    }
  };

  const incidentTickets = filteredTickets.filter((t) => !isServiceOrTask(t.reference));
  const serviceTaskTickets = filteredTickets.filter((t) => isServiceOrTask(t.reference));

  const renderTicketTable = (title: string, rows: Ticket[]) => (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
      <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
        <h2 className="text-sm font-semibold text-slate-900">
          {title} ({rows.length})
        </h2>
      </div>
      {rows.length === 0 ? (
        <div className="p-6 text-center text-xs text-slate-500">
          No tickets in this group. Click <strong>Import IFS Export</strong> to load shift tickets.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
              <tr>
                <th className="p-3">Reference</th>
                <th className="p-3">Priority</th>
                <th className="p-3">Item / Domain</th>
                <th className="p-3">Summary</th>
                <th className="p-3">Assigned User</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Logs</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {rows.map((t) => (
                <tr
                  key={t.id}
                  onClick={() => openTicketInPlace(t)}
                  className={`cursor-pointer transition ${
                    t.missing_from_latest_import
                      ? "bg-amber-50/70 hover:bg-amber-100/70"
                      : "hover:bg-slate-50"
                  }`}
                >
                  <td className="p-3 font-mono font-semibold text-blue-700">
                    #{t.reference}
                    <span className="ml-1.5 px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-sans font-semibold">
                      ✨ AI
                    </span>
                    {t.missing_from_latest_import && (
                      <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-200 text-amber-900 text-[10px]">
                        MISSING
                      </span>
                    )}
                  </td>
                  <td className="p-3 text-slate-700">{t.priority}</td>
                  <td className="p-3 text-slate-700">{t.item_name}</td>
                  <td className="p-3 text-slate-900 font-medium max-w-md truncate">{t.summary}</td>
                  <td className="p-3 text-slate-700">
                    {t.assigned_user_name || <span className="text-slate-400 italic">Unassigned</span>}
                  </td>
                  <td className="p-3">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        t.status === "CLOSED"
                          ? "bg-slate-200 text-slate-700"
                          : "bg-emerald-50 text-emerald-700"
                      }`}
                    >
                      {t.status}
                    </span>
                  </td>
                  <td className="p-3 text-right font-mono text-slate-600">{t.logs.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Shift Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Shift Command Center</h2>
          <p className="text-xs text-slate-500">
            Import IFS Assyst tickets, log investigations, and prepare shift handover.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="cursor-pointer inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition">
            <Upload className="w-3.5 h-3.5 text-blue-600" />
            {importing ? "Importing..." : "Import IFS Export"}
            <input type="file" accept=".csv,.xlsx,.xlsm" onChange={handleShiftImport} className="hidden" />
          </label>
          <button
            onClick={() => setShowNewTicket(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
          >
            <Plus className="w-3.5 h-3.5" /> New Ticket
          </button>
          <button
            onClick={() => setShowHandover(true)}
            disabled={!shift}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-xs transition disabled:opacity-50"
          >
            <ClipboardList className="w-3.5 h-3.5" /> Prepare HO
          </button>
        </div>
      </div>

      {bannerMsg && (
        <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-blue-800 text-xs font-medium flex justify-between items-center">
          <span>{bannerMsg}</span>
          <button onClick={() => setBannerMsg(null)}><X className="w-4 h-4" /></button>
        </div>
      )}
      {bannerError && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex justify-between items-center">
          <span>{bannerError}</span>
          <button onClick={() => setBannerError(null)}><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* Clickable KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <button
          onClick={() => setSearchFilter("")}
          className="text-left bg-white rounded-2xl border border-slate-200 p-4 shadow-xs hover:border-blue-400 transition"
        >
          <span className="text-xs text-slate-500 font-medium block">Open Shift Tickets</span>
          <span className="text-2xl font-bold text-slate-900 mt-1 block">{openTickets.length}</span>
          <span className="text-[11px] text-blue-600 mt-1 inline-block">View active queue →</span>
        </button>

        <Link
          href="/events"
          className="text-left bg-white rounded-2xl border border-slate-200 p-4 shadow-xs hover:border-blue-400 transition block"
        >
          <span className="text-xs text-slate-500 font-medium">Upcoming Major Events</span>
          <div className="text-2xl font-bold text-slate-900 mt-1">{upcomingEvents.length}</div>
          <span className="text-[11px] text-blue-600 mt-1 inline-block">View all major events →</span>
        </Link>

        <Link
          href="/events"
          className="text-left bg-white rounded-2xl border border-slate-200 p-4 shadow-xs hover:border-blue-400 transition block"
        >
          <span className="text-xs text-slate-500 font-medium">Pending Shift/Day Tasks</span>
          <div className="text-2xl font-bold text-indigo-700 mt-1">{pendingTasks.length}</div>
          <span className="text-[11px] text-indigo-600 mt-1 inline-block">View all tasks →</span>
        </Link>
      </div>

      {missingTickets.length > 0 && (
        <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 flex items-center gap-2.5 text-amber-900 text-xs">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            <strong>{missingTickets.length} previously OPEN ticket(s)</strong> were not in the latest IFS export. Click any highlighted row below to add closing/resolving comments.
          </span>
        </div>
      )}

      {/* Upcoming Major Events (Next 2) & Pending Tasks */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-blue-600" /> Upcoming Major Events (Next 2)
            </h2>
            <Link href="/events" className="text-xs text-blue-600 hover:underline font-medium">
              View All →
            </Link>
          </div>
          {upcomingEvents.length === 0 ? (
            <p className="text-xs text-slate-500">No upcoming major events scheduled.</p>
          ) : (
            <div className="space-y-2">
              {upcomingEvents.slice(0, 2).map((ev) => (
                <button
                  key={ev.id}
                  onClick={() => setPopupRef({ docType: "major_event", sourceId: ev.id })}
                  className="w-full text-left p-2.5 rounded-xl border border-slate-200 bg-slate-50/60 hover:bg-slate-100/70 flex items-center justify-between gap-2 text-xs"
                >
                  <span className="min-w-0 block">
                    <span className="font-semibold text-slate-900 truncate block">{ev.title}</span>
                    <span className="text-[11px] text-slate-500 block">
                      {ev.event_type} · {ev.affected_item || "All"}
                    </span>
                  </span>
                  <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-semibold shrink-0">
                    {ev.event_date}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Pending Tasks ({pendingTasks.length})
            </h2>
            <Link href="/events" className="text-xs text-blue-600 hover:underline font-medium">
              All Tasks →
            </Link>
          </div>
          {pendingTasks.length === 0 ? (
            <p className="text-xs text-slate-500">All shift/day tasks completed.</p>
          ) : (
            <div className="space-y-2">
              {pendingTasks.slice(0, 4).map((t) => (
                <button
                  key={t.id}
                  onClick={() => setConfirmCompleteTask(t)}
                  className="w-full text-left p-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center gap-2.5 text-xs"
                >
                  <Square className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="font-medium text-slate-800 truncate flex-1">{t.title}</span>
                  <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-semibold">
                    {t.shift_scope} · {t.due_date}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Filter Bar + Clear Shift Import */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-80">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
          <input
            value={searchFilter}
            onChange={(e) => setSearchFilter(e.target.value)}
            placeholder="Filter tickets by ID, summary, item, user..."
            className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        {tickets.length > 0 && (
          <button
            onClick={() => setShowClearShiftModal(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-300 bg-red-50 text-red-700 text-xs font-semibold hover:bg-red-100"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear Shift Import
          </button>
        )}
      </div>

      {loadingHome ? (
        <TableSkeleton rows={5} cols={6} />
      ) : (
        <>
          {renderTicketTable("Incidents", incidentTickets)}
          {renderTicketTable("Service Requests & Tasks (T / S)", serviceTaskTickets)}
        </>
      )}

      {selectedTicketId !== null && (
        <TicketDrawer
          ticketId={selectedTicketId}
          engineerName={engineerName}
          onClose={closeTicketInPlace}
          onUpdated={async () => {
            const fresh = await api.getTicket(selectedTicketId);
            setTickets((prev) => prev.map((t) => (t.id === fresh.id ? fresh : t)));
          }}
        />
      )}

      {showHandover && shift && (
        <HandoverModal
          shift={shift}
          onClose={() => setShowHandover(false)}
          onFinalized={() => {
            setShowHandover(false);
            loadDashboard();
          }}
        />
      )}

      {popupRef && (
        <ReferencePopup
          docType={popupRef.docType}
          sourceId={popupRef.sourceId}
          onClose={() => setPopupRef(null)}
        />
      )}

      {confirmCompleteTask && (
        <TaskCompleteConfirmModal
          task={confirmCompleteTask}
          onCancel={() => setConfirmCompleteTask(null)}
          onConfirm={async () => {
            const completedId = confirmCompleteTask.id;
            await api.toggleTask(completedId, true);
            setConfirmCompleteTask(null);
            setPendingTasks((prev) => prev.filter((t) => t.id !== completedId));
          }}
        />
      )}

      {showClearShiftModal && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setShowClearShiftModal(false); }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="bg-white rounded-2xl border border-red-200 shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-full bg-red-100 text-red-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-slate-900">Clear Active Shift Tickets?</h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Removes only brand-new untouched tickets from this shift. Any ticket that is{" "}
                  <strong>CLOSED</strong>, has <strong>Investigation Logs</strong>, or has{" "}
                  <strong>Shift Handover records</strong> is safely preserved in the database
                  (removed from Home view only).
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowClearShiftModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearingShift}
                onClick={async () => {
                  setClearingShift(true);
                  try {
                    const res = await api.clearShiftActiveTickets();
                    setShowClearShiftModal(false);
                    setBannerMsg(
                      `Home cleared: ${res.deleted_tickets} untouched ticket(s) removed, ${res.archived_tickets} closed/logged/HO ticket(s) safely preserved in archive.`
                    );
                    setTickets([]);
                  } finally {
                    setClearingShift(false);
                  }
                }}
                className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50"
              >
                {clearingShift ? "Clearing..." : "Yes, Clear Shift Tickets"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showNewTicket && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setShowNewTicket(false); }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <form
            onSubmit={handleCreateManualTicket}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-xl p-6 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Create Mid-Shift Ticket</h3>
              <button type="button" onClick={() => setShowNewTicket(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input
                required
                value={newRef}
                onChange={(e) => setNewRef(e.target.value)}
                placeholder="IFS Reference ID (e.g. 1270999)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
              <select
                value={newPriority}
                onChange={(e) => setNewPriority(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs bg-white"
              >
                <option value="1 - CRITICAL">1 - CRITICAL</option>
                <option value="2 - HIGH">2 - HIGH</option>
                <option value="3 - MODERATE">3 - MODERATE</option>
                <option value="4 - LOW">4 - LOW</option>
              </select>
            </div>
            <input
              required
              value={newItem}
              onChange={(e) => setNewItem(e.target.value)}
              placeholder="Item Name (e.g. H-D.com eCommerce)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
            <input
              required
              value={newSummary}
              onChange={(e) => setNewSummary(e.target.value)}
              placeholder="Ticket Summary"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
            <RichTextEditor
              value={newDesc}
              onChange={setNewDesc}
              placeholder="Issue description, tables, or pasted screenshots..."
              minHeight="110px"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewTicket(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
              >
                Create Ticket
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
