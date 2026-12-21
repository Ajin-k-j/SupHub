"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Search, Ticket as TicketIcon } from "lucide-react";
import { useAppContext } from "@/context/AppContext";
import { api } from "@/lib/api";
import type { Ticket } from "@/lib/types";
import { TableSkeleton } from "./Skeletons";
import TicketDrawer from "./TicketDrawer";

interface AllTicketsViewProps {
  engineerName: string;
  onChanged: () => void;
}

export default function AllTicketsView({ engineerName }: AllTicketsViewProps) {
  const { setActiveAiContext } = useAppContext();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [totalPages, setTotalPages] = useState(1);
  const [availableItems, setAvailableItems] = useState<string[]>([]);
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "OPEN" | "CLOSED">("ALL");
  const [typeFilter, setTypeFilter] = useState<"ALL" | "INCIDENT" | "SERVICE_TASK">("ALL");
  const [itemFilter, setItemFilter] = useState<string>("ALL");
  const [sourceFilter, setSourceFilter] = useState<string>("ALL");

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQ(q);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  const loadTickets = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listTicketsPaged({
        page,
        page_size: pageSize,
        status: statusFilter,
        ticket_type: typeFilter,
        item_name: itemFilter,
        source: sourceFilter,
        q: debouncedQ,
      });
      setTickets(res.items);
      setTotal(res.total);
      setTotalPages(res.total_pages);
      setAvailableItems(res.available_items);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, statusFilter, typeFilter, itemFilter, sourceFilter, debouncedQ]);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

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

  const startRow = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endRow = Math.min(total, page * pageSize);

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <TicketIcon className="w-4 h-4 text-blue-600" />
            All Tickets ({total.toLocaleString()})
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
            onChange={(e) => {
              setStatusFilter(e.target.value as "ALL" | "OPEN" | "CLOSED");
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white"
          >
            <option value="ALL">All Statuses</option>
            <option value="OPEN">OPEN</option>
            <option value="CLOSED">CLOSED</option>
          </select>

          <select
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value as "ALL" | "INCIDENT" | "SERVICE_TASK");
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white"
          >
            <option value="ALL">All Types</option>
            <option value="INCIDENT">Incidents</option>
            <option value="SERVICE_TASK">Service / Tasks (T/S)</option>
          </select>

          <select
            value={itemFilter}
            onChange={(e) => {
              setItemFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white"
          >
            <option value="ALL">All Items / Domains</option>
            {availableItems.map((it) => (
              <option key={it} value={it}>
                {it}
              </option>
            ))}
          </select>

          <select
            value={sourceFilter}
            onChange={(e) => {
              setSourceFilter(e.target.value);
              setPage(1);
            }}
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
        {loading && tickets.length === 0 ? (
          <TableSkeleton rows={8} cols={6} />
        ) : tickets.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No tickets match the selected filters.
          </div>
        ) : (
          <div className={`overflow-x-auto transition-opacity ${loading ? "opacity-60" : "opacity-100"}`}>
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
                {tickets.map((t) => (
                  <tr
                    key={t.id}
                    onClick={() => openTicketInPlace(t)}
                    className="cursor-pointer hover:bg-slate-50 transition"
                  >
                    <td className="p-3 font-mono font-semibold text-blue-700">#{t.reference}</td>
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

        {/* Pagination Footer */}
        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
          <div className="flex items-center gap-3">
            <span>
              Showing <strong>{startRow}</strong>–<strong>{endRow}</strong> of{" "}
              <strong>{total.toLocaleString()}</strong>
            </span>
            <label className="inline-flex items-center gap-1.5">
              <span>Per page:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
              >
                <option value={15}>15</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 bg-white font-medium hover:bg-slate-100 disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> Prev
            </button>
            <span className="font-medium text-slate-700">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 bg-white font-medium hover:bg-slate-100 disabled:opacity-40"
            >
              Next <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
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
