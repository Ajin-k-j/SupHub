"use client";

import { useEffect, useMemo, useState } from "react";
import { Search, Sparkles, Ticket as TicketIcon } from "lucide-react";
import { useAppContext } from "@/context/AppContext";
import { api } from "@/lib/api";
import type { Ticket } from "@/lib/types";
import { TableSkeleton } from "./Skeletons";
import TicketDrawer from "./TicketDrawer";

interface AllTicketsViewProps {
  engineerName: string;
  onChanged: () => void;
}

function isServiceOrTask(ref: string): boolean {
  const r = (ref || "").trim().toUpperCase();
  return r.startsWith("T") || r.startsWith("S");
}

export default function AllTicketsView({ engineerName }: AllTicketsViewProps) {
  const { setActiveAiContext } = useAppContext();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);

  useEffect(() => {
    const onPopState = () => {
      if (window.location.pathname === "/tickets") {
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
    if (window.location.pathname !== "/tickets") {
      window.history.pushState(null, "", "/tickets");
    }
  };
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "OPEN" | "CLOSED">("ALL");
  const [typeFilter, setTypeFilter] = useState<"ALL" | "INCIDENT" | "SERVICE_TASK">("ALL");
  const [itemFilter, setItemFilter] = useState<string>("ALL");
  const [sourceFilter, setSourceFilter] = useState<string>("ALL");

  const loadTickets = async () => {
    setLoading(true);
    try {
      setTickets(await api.listTickets());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTickets();
  }, []);

  const uniqueItems = useMemo(() => {
    const set = new Set<string>();
    for (const t of tickets) {
      if (t.item_name.trim()) set.add(t.item_name.trim());
    }
    return Array.from(set).sort();
  }, [tickets]);

  const filtered = useMemo(() => {
    return tickets.filter((t) => {
      if (statusFilter !== "ALL" && t.status.toUpperCase() !== statusFilter) return false;
      const svc = isServiceOrTask(t.reference);
      if (typeFilter === "INCIDENT" && svc) return false;
      if (typeFilter === "SERVICE_TASK" && !svc) return false;
      if (itemFilter !== "ALL" && t.item_name.trim() !== itemFilter) return false;
      if (sourceFilter !== "ALL" && t.source !== sourceFilter) return false;
      if (q.trim()) {
        const ql = q.toLowerCase();
        const match =
          t.reference.toLowerCase().includes(ql) ||
          t.summary.toLowerCase().includes(ql) ||
          t.item_name.toLowerCase().includes(ql) ||
          t.assigned_user_name.toLowerCase().includes(ql) ||
          t.description.toLowerCase().includes(ql);
        if (!match) return false;
      }
      return true;
    });
  }, [tickets, q, statusFilter, typeFilter, itemFilter, sourceFilter]);

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <TicketIcon className="w-4 h-4 text-blue-600" />
            All Tickets ({filtered.length} of {tickets.length})
          </h2>
        </div>

        {/* Multi-Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
          <div className="relative lg:col-span-2">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search ID, summary, description, user..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 bg-white"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "ALL" | "OPEN" | "CLOSED")}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white"
          >
            <option value="ALL">All Statuses</option>
            <option value="OPEN">OPEN</option>
            <option value="CLOSED">CLOSED</option>
          </select>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as "ALL" | "INCIDENT" | "SERVICE_TASK")}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white"
          >
            <option value="ALL">All Types</option>
            <option value="INCIDENT">Incidents</option>
            <option value="SERVICE_TASK">Service / Tasks (T/S)</option>
          </select>

          <select
            value={itemFilter}
            onChange={(e) => setItemFilter(e.target.value)}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white"
          >
            <option value="ALL">All Items / Domains</option>
            {uniqueItems.map((it) => (
              <option key={it} value={it}>
                {it}
              </option>
            ))}
          </select>

          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white"
          >
            <option value="ALL">All Sources</option>
            <option value="IFS_IMPORT">Shift Import</option>
            <option value="HISTORICAL_DUMP">Historical Dump</option>
            <option value="MANUAL">Manual</option>
          </select>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {loading ? (
          <TableSkeleton rows={8} cols={6} />
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No tickets match the selected filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                <tr>
                  <th className="p-3">Reference</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Priority</th>
                  <th className="p-3">Item / Domain</th>
                  <th className="p-3">Summary</th>
                  <th className="p-3">Assigned User</th>
                  <th className="p-3">Source</th>
                  <th className="p-3 text-right">Logs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filtered.map((t) => (
                  <tr
                    key={t.id}
                    onClick={() => openTicketInPlace(t)}
                    className="cursor-pointer hover:bg-slate-50 transition"
                  >
                    <td className="p-3 font-mono font-semibold text-blue-700">
                      <span className="inline-flex items-center gap-1.5">
                        #{t.reference}
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-sans font-semibold">
                          <Sparkles className="w-2.5 h-2.5" /> AI
                        </span>
                      </span>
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
                    <td className="p-3 text-slate-700">{t.priority}</td>
                    <td className="p-3 text-slate-700">{t.item_name || "—"}</td>
                    <td className="p-3 text-slate-900 font-medium max-w-md truncate">{t.summary}</td>
                    <td className="p-3 text-slate-700">{t.assigned_user_name || "Unassigned"}</td>
                    <td className="p-3 text-slate-500">{t.source}</td>
                    <td className="p-3 text-right font-mono text-slate-600">{t.logs.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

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
    </div>
  );
}
