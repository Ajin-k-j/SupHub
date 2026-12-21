"use client";

import { useEffect, useMemo, useState } from "react";
import { Calendar as CalendarIcon, CheckCircle2, ChevronLeft, ChevronRight, Clock, Loader2, User, X } from "lucide-react";
import { api } from "@/lib/api";
import type { HandoverPrepareResponse, ShiftSession } from "@/lib/types";
import { CardGridSkeleton } from "./Skeletons";

export default function HandoverHistoryView() {
  const [shifts, setShifts] = useState<ShiftSession[]>([]);
  const [loadingShifts, setLoadingShifts] = useState(true);
  const [currentMonth, setCurrentMonth] = useState<Date | null>(null);
  const [selectedHO, setSelectedHO] = useState<HandoverPrepareResponse | null>(null);
  const [loadingHO, setLoadingHO] = useState(false);

  useEffect(() => {
    const now = new Date();
    setCurrentMonth(new Date(now.getFullYear(), now.getMonth(), 1));
    setLoadingShifts(true);
    api
      .listShifts()
      .then(setShifts)
      .catch(() => {})
      .finally(() => setLoadingShifts(false));
  }, []);

  const calendarDays = useMemo(() => {
    if (!currentMonth) return [];
    const year = currentMonth.getFullYear();
    const month = currentMonth.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: { dateStr: string | null; dayNum: number | null }[] = [];
    for (let i = 0; i < firstDay; i++) cells.push({ dateStr: null, dayNum: null });
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      cells.push({ dateStr, dayNum: d });
    }
    return cells;
  }, [currentMonth]);

  const handleOpenShift = async (shiftId: number) => {
    setLoadingHO(true);
    try {
      const res = await api.prepareHandover(shiftId);
      setSelectedHO(res);
    } finally {
      setLoadingHO(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <CalendarIcon className="w-4 h-4 text-blue-600" />
            Shift Handover Calendar (S1 / S2 / S3)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Click any shift badge on the calendar to inspect the full handover, comments, and submitter.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() =>
              currentMonth &&
              setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1))
            }
            className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-sm font-semibold text-slate-800 min-w-36 text-center">
            {currentMonth
              ? currentMonth.toLocaleString("default", { month: "long", year: "numeric" })
              : "..."}
          </span>
          <button
            onClick={() =>
              currentMonth &&
              setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1))
            }
            className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {loadingShifts ? (
        <CardGridSkeleton count={4} />
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-slate-500 mb-2">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
              <div key={d} className="py-1">
                {d}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-2">
            {calendarDays.map((cell, idx) => {
              if (!cell.dateStr) {
                return <div key={idx} className="h-28 rounded-xl bg-slate-50/50" />;
              }
              const dayShifts = shifts
                .filter((s) => s.shift_date === cell.dateStr)
                .sort((a, b) => a.shift_code.localeCompare(b.shift_code));

              return (
                <div
                  key={cell.dateStr}
                  className="h-28 rounded-xl border border-slate-200 bg-white p-2 flex flex-col overflow-hidden"
                >
                  <span className="text-[11px] font-semibold text-slate-600 mb-1.5">
                    {cell.dayNum}
                  </span>
                  <div className="space-y-1 overflow-y-auto">
                    {dayShifts.map((s) => (
                      <button
                        key={s.id}
                        onClick={() => handleOpenShift(s.id)}
                        className={`w-full text-left px-2 py-1 rounded-lg text-[11px] font-semibold flex items-center justify-between gap-1 border transition ${
                          s.status === "HANDED_OVER"
                            ? "bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100"
                            : "bg-blue-50 border-blue-200 text-blue-800 hover:bg-blue-100"
                        }`}
                      >
                        <span>{s.shift_code}</span>
                        <span className="text-[10px] font-normal truncate">{s.engineer_name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {loadingHO && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/25 backdrop-blur-[1px]">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-lg px-5 py-3.5 flex items-center gap-2.5 text-xs font-medium text-slate-700">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
            <span>Loading shift handover...</span>
          </div>
        </div>
      )}

      {selectedHO && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedHO(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-5xl max-h-[88vh] flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 rounded-t-2xl flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {selectedHO.shift.shift_code} Handover — {selectedHO.shift.shift_date}
                </h3>
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 mt-1">
                  <span className="inline-flex items-center gap-1">
                    <User className="w-3.5 h-3.5" /> Submitted by:{" "}
                    <strong>{selectedHO.shift.engineer_name}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    {selectedHO.shift.status === "HANDED_OVER" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Clock className="w-3.5 h-3.5 text-blue-600" />
                    )}
                    Status: <strong>{selectedHO.shift.status}</strong>
                  </span>
                  {selectedHO.shift.ended_at && (
                    <span>
                      Submitted at: {new Date(selectedHO.shift.ended_at).toLocaleString()}
                    </span>
                  )}
                </div>
              </div>
              <button
                onClick={() => setSelectedHO(null)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="px-3 py-1 rounded-lg bg-slate-100 text-slate-800 font-semibold">
                  Total: {selectedHO.rows.length}
                </span>
                <span className="px-3 py-1 rounded-lg bg-blue-50 text-blue-800 font-semibold">
                  Incidents: {selectedHO.incident_count}
                </span>
                <span className="px-3 py-1 rounded-lg bg-indigo-50 text-indigo-800 font-semibold">
                  Service / Tasks: {selectedHO.service_task_count}
                </span>
                <span className="px-3 py-1 rounded-lg bg-emerald-50 text-emerald-800 font-semibold">
                  Closed: {selectedHO.closed_in_shift_count}
                </span>
                <span className="px-3 py-1 rounded-lg bg-slate-100 text-slate-800 font-semibold">
                  HO to Next Shift: {selectedHO.ho_next_shift_count}
                </span>
              </div>

              {selectedHO.shift.handover_notes && (
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                  <strong className="text-slate-700 block mb-1">Shift Handover Notes:</strong>
                  <p className="text-slate-800 whitespace-pre-wrap">
                    {selectedHO.shift.handover_notes}
                  </p>
                </div>
              )}

              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-100 text-slate-600 font-semibold">
                    <tr>
                      <th className="p-2.5 border-b border-slate-200">Ticket ID</th>
                      <th className="p-2.5 border-b border-slate-200">Status</th>
                      <th className="p-2.5 border-b border-slate-200">Assigned User</th>
                      <th className="p-2.5 border-b border-slate-200">Summary</th>
                      <th className="p-2.5 border-b border-slate-200">
                        {selectedHO.shift.shift_code} Comments
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {selectedHO.rows.map((r) => (
                      <tr key={r.ticket_id} className="bg-white">
                        <td className="p-2.5 font-mono font-semibold text-blue-700 align-top">
                          #{r.reference}
                        </td>
                        <td className="p-2.5 align-top">{r.status}</td>
                        <td className="p-2.5 align-top">{r.assigned_user_name}</td>
                        <td className="p-2.5 align-top">{r.summary}</td>
                        <td className="p-2.5 align-top whitespace-pre-wrap text-slate-700">
                          {r.shift_comments || <span className="text-slate-400 italic">—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
