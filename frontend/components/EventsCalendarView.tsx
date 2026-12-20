"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  Calendar as CalendarIcon,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Plus,
  Square,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { api } from "@/lib/api";
import type { MajorEvent, ShiftTask } from "@/lib/types";
import ReferencePopup from "./ReferencePopup";
import RichTextEditor, { RichContent } from "./RichTextEditor";
import { CardGridSkeleton } from "./Skeletons";
import TaskCompleteConfirmModal from "./TaskCompleteConfirmModal";

interface EventsCalendarViewProps {
  engineerName: string;
  onTasksChanged: () => void;
}

export default function EventsCalendarView({
  engineerName,
  onTasksChanged,
}: EventsCalendarViewProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [events, setEvents] = useState<MajorEvent[]>([]);
  const [tasks, setTasks] = useState<ShiftTask[]>([]);
  const [currentMonth, setCurrentMonth] = useState<Date | null>(null);
  const [todayStr, setTodayStr] = useState("");

  // Event modal state
  const [showEventModal, setShowEventModal] = useState(false);
  const [editingEventId, setEditingEventId] = useState<number | null>(null);
  const [evTitle, setEvTitle] = useState("");
  const [evType, setEvType] = useState<"Major Event" | "Update" | "Known Issue">("Update");
  const [evItem, setEvItem] = useState("H-D.com eCommerce");
  const [evSeverity, setEvSeverity] = useState<"LOW" | "MEDIUM" | "HIGH" | "CRITICAL">("MEDIUM");
  const [evStatus, setEvStatus] = useState<"SCHEDULED" | "ACTIVE" | "RESOLVED">("ACTIVE");
  const [evDate, setEvDate] = useState("");
  const [evDesc, setEvDesc] = useState("");

  // Task modal state
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDate, setTaskDate] = useState("");
  const [taskScope, setTaskScope] = useState<"S1" | "S2" | "S3" | "ALL_DAY">("ALL_DAY");
  const [taskEventId, setTaskEventId] = useState<string>("");
  const [taskDesc, setTaskDesc] = useState("");
  const [confirmCompleteTask, setConfirmCompleteTask] = useState<ShiftTask | null>(null);
  const [viewEventId, setViewEventId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [evs, tsks] = await Promise.all([
        api.listEvents(),
        api.listTasks({ pending_only: true }),
      ]);
      setEvents(evs);
      setTasks(tsks);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const evParam = searchParams.get("event");
    if (evParam && Number.isFinite(Number(evParam))) {
      setViewEventId(Number(evParam));
    } else {
      setViewEventId(null);
    }
  }, [searchParams]);

  const openEventUrl = (evId: number) => {
    setViewEventId(evId);
    router.push(`/events?event=${evId}`);
  };

  const closeEventUrl = () => {
    setViewEventId(null);
    router.push("/events");
  };

  useEffect(() => {
    const now = new Date();
    setCurrentMonth(new Date(now.getFullYear(), now.getMonth(), 1));
    const iso = now.toISOString().slice(0, 10);
    setTodayStr(iso);
    setEvDate(iso);
    setTaskDate(iso);
    loadAll();
  }, []);

  const openNewEventModal = () => {
    setEditingEventId(null);
    setEvTitle("");
    setEvType("Update");
    setEvItem("H-D.com eCommerce");
    setEvSeverity("MEDIUM");
    setEvStatus("ACTIVE");
    setEvDate(new Date().toISOString().slice(0, 10));
    setEvDesc("");
    setShowEventModal(true);
  };

  const openEditEventModal = (ev: MajorEvent) => {
    setEditingEventId(ev.id);
    setEvTitle(ev.title);
    setEvType(ev.event_type);
    setEvItem(ev.affected_item);
    setEvSeverity(ev.severity);
    setEvStatus(ev.status);
    setEvDate(ev.event_date);
    setEvDesc(ev.description);
    setShowEventModal(true);
  };

  const openNewTaskModal = () => {
    setEditingTaskId(null);
    setTaskTitle("");
    setTaskDesc("");
    setTaskDate(new Date().toISOString().slice(0, 10));
    setTaskScope("ALL_DAY");
    setTaskEventId("");
    setShowTaskModal(true);
  };

  const openEditTaskModal = (t: ShiftTask) => {
    setEditingTaskId(t.id);
    setTaskTitle(t.title);
    setTaskDesc(t.description);
    setTaskDate(t.due_date);
    setTaskScope(t.shift_scope);
    setTaskEventId(t.major_event_id ? String(t.major_event_id) : "");
    setShowTaskModal(true);
  };

  const handleSaveEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim()) return;
    setSaving(true);
    try {
      if (editingEventId) {
        await api.updateEvent(editingEventId, {
          title: evTitle,
          event_type: evType,
          affected_item: evItem,
          severity: evSeverity,
          status: evStatus,
          event_date: evDate,
          description: evDesc,
        });
      } else {
        await api.createEvent({
          title: evTitle,
          event_type: evType,
          affected_item: evItem,
          severity: evSeverity,
          status: evStatus,
          event_date: evDate,
          description: evDesc,
          created_by: engineerName,
        });
      }
      setShowEventModal(false);
      await loadAll();
      onTasksChanged();
    } finally {
      setSaving(false);
    }
  };

  const handleSaveTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    setSaving(true);
    try {
      if (editingTaskId) {
        await api.updateTask(editingTaskId, {
          title: taskTitle,
          description: taskDesc,
          due_date: taskDate,
          shift_scope: taskScope,
          assigned_to: engineerName,
          major_event_id: taskEventId ? Number(taskEventId) : null,
        });
      } else {
        await api.createTask({
          title: taskTitle,
          description: taskDesc,
          due_date: taskDate,
          shift_scope: taskScope,
          assigned_to: engineerName,
          major_event_id: taskEventId ? Number(taskEventId) : null,
        });
      }
      setShowTaskModal(false);
      await loadAll();
      onTasksChanged();
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmCompleteTask = async () => {
    if (!confirmCompleteTask) return;
    setSaving(true);
    try {
      await api.toggleTask(confirmCompleteTask.id, true);
      setConfirmCompleteTask(null);
      await loadAll();
      onTasksChanged();
    } finally {
      setSaving(false);
    }
  };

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

  const displayedTasks = tasks;

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
          <CalendarIcon className="w-4 h-4 text-blue-600" />
          Major Events, Updates &amp; Shift Tasks
        </h2>
        <div className="flex items-center gap-2">
          <button
            onClick={openNewEventModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Zap className="w-3.5 h-3.5 text-blue-600" /> Add Event / Update
          </button>
          <button
            onClick={openNewTaskModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
          >
            <Plus className="w-3.5 h-3.5" /> Add Task
          </button>
        </div>
      </div>

      {/* Main Split: Calendar (left) + Events & Tasks lists (right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-4">
            <span className="text-sm font-semibold text-slate-800">Schedule Calendar</span>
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
              <span className="text-sm font-semibold text-slate-800 min-w-32 text-center">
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

          <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-slate-500 mb-1">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
              <div key={d} className="py-1">
                {d}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1.5">
            {calendarDays.map((cell, idx) => {
              if (!cell.dateStr) {
                return <div key={idx} className="h-24 rounded-lg bg-slate-50/50" />;
              }
              const dayEvents = events.filter((e) => e.event_date === cell.dateStr);
              const dayTasks = tasks.filter((t) => t.due_date === cell.dateStr);
              const isToday = Boolean(todayStr && cell.dateStr === todayStr);

              return (
                <div
                  key={cell.dateStr}
                  className={`h-24 rounded-lg border p-1.5 flex flex-col overflow-hidden ${
                    isToday ? "border-blue-400 bg-blue-50/30" : "border-slate-200 bg-white"
                  }`}
                >
                  <span
                    className={`text-[11px] font-semibold mb-1 ${
                      isToday ? "text-blue-700" : "text-slate-600"
                    }`}
                  >
                    {cell.dayNum}
                  </span>
                  <div className="space-y-0.5 overflow-y-auto text-[10px]">
                    {dayEvents.map((ev) => (
                      <button
                        type="button"
                        key={ev.id}
                        onClick={() => openEventUrl(ev.id)}
                        className="w-full text-left px-1 py-0.5 rounded bg-blue-100 text-blue-900 hover:bg-blue-200 font-medium truncate block"
                        title={`${ev.event_type}: ${ev.title}`}
                      >
                        {ev.title}
                      </button>
                    ))}
                    {dayTasks.map((t) => (
                      <div
                        key={t.id}
                        className={`px-1 py-0.5 rounded truncate ${
                          t.is_completed
                            ? "bg-slate-100 text-slate-400 line-through"
                            : "bg-slate-100 text-slate-800"
                        }`}
                        title={`${t.shift_scope}: ${t.title}`}
                      >
                        [{t.shift_scope}] {t.title}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Column: Events List & Tasks List */}
        <div className="lg:col-span-5 space-y-5">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Major Events / Updates / Issues ({events.length})
            </h3>
            {loading ? (
              <CardGridSkeleton count={2} />
            ) : events.length === 0 ? (
              <p className="text-xs text-slate-500">No events recorded yet.</p>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {events.map((ev) => (
                  <div
                    key={ev.id}
                    className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => openEventUrl(ev.id)}
                      className="text-left text-xs font-semibold text-blue-700 hover:underline truncate flex-1"
                    >
                      {ev.title}
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => openEditEventModal(ev)}
                        className="text-slate-400 hover:text-blue-600"
                        title="Edit event"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        onClick={async () => {
                          await api.deleteEvent(ev.id);
                          await loadAll();
                          onTasksChanged();
                        }}
                        className="text-slate-400 hover:text-red-600"
                        title="Delete event"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Active Shift &amp; Day Tasks ({displayedTasks.length})
              </h3>
            </div>
            {displayedTasks.length === 0 ? (
              <p className="text-xs text-slate-500">No active tasks.</p>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {displayedTasks.map((t) => (
                  <div
                    key={t.id}
                    className="p-3 rounded-xl border border-slate-200 bg-white flex items-start gap-2.5"
                  >
                    <button
                      onClick={() => setConfirmCompleteTask(t)}
                      className="mt-0.5 shrink-0"
                      title="Mark task complete"
                    >
                      <Square className="w-4 h-4 text-slate-400 hover:text-blue-600" />
                    </button>
                    <div className="min-w-0 flex-1">
                      <div
                        className={`text-xs font-semibold ${
                          t.is_completed ? "line-through text-slate-400" : "text-slate-900"
                        }`}
                      >
                        {t.title}
                      </div>
                      {t.description && (
                        <div className="text-xs text-slate-600 mt-1">
                          <RichContent html={t.description} />
                        </div>
                      )}
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Due {t.due_date} · Scope: {t.shift_scope}
                      </div>
                    </div>
                    <button
                      onClick={() => openEditTaskModal(t)}
                      className="text-slate-400 hover:text-blue-600 shrink-0"
                      title="Edit task"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Add / Edit Major Event Modal */}
      {showEventModal && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowEventModal(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <form
            onSubmit={handleSaveEvent}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-xl p-6 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {editingEventId ? "Update Major Event / Issue" : "Add Major Event / Update / Issue"}
              </h3>
              <button type="button" onClick={() => setShowEventModal(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <input
              required
              value={evTitle}
              onChange={(e) => setEvTitle(e.target.value)}
              placeholder="Title (e.g. Hybris SSO Patch Deployment)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-3 gap-2">
              <select
                value={evType}
                onChange={(e) => setEvType(e.target.value as "Major Event" | "Update" | "Known Issue")}
                className="rounded-lg border border-slate-300 px-2 py-2 text-xs bg-white"
              >
                <option value="Update">Update / Change</option>
                <option value="Major Event">Major Event</option>
                <option value="Known Issue">Known Issue</option>
              </select>
              <select
                value={evSeverity}
                onChange={(e) => setEvSeverity(e.target.value as "LOW" | "MEDIUM" | "HIGH" | "CRITICAL")}
                className="rounded-lg border border-slate-300 px-2 py-2 text-xs bg-white"
              >
                <option value="LOW">LOW</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="HIGH">HIGH</option>
                <option value="CRITICAL">CRITICAL</option>
              </select>
              <select
                value={evStatus}
                onChange={(e) => setEvStatus(e.target.value as "SCHEDULED" | "ACTIVE" | "RESOLVED")}
                className="rounded-lg border border-slate-300 px-2 py-2 text-xs bg-white"
              >
                <option value="SCHEDULED">SCHEDULED</option>
                <option value="ACTIVE">ACTIVE</option>
                <option value="RESOLVED">RESOLVED</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                value={evItem}
                onChange={(e) => setEvItem(e.target.value)}
                placeholder="Affected Item"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
              <input
                type="date"
                value={evDate}
                onChange={(e) => setEvDate(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <RichTextEditor
              value={evDesc}
              onChange={setEvDesc}
              placeholder="Impact, symptoms, tables, or screenshots..."
              minHeight="110px"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowEventModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                disabled={saving}
                type="submit"
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
              >
                {editingEventId ? "Update Event" : "Save & Vector-Index Event"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add / Edit Shift Task Modal */}
      {showTaskModal && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowTaskModal(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <form
            onSubmit={handleSaveTask}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-xl p-6 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {editingTaskId ? "Update Shift / Day Task" : "Add Shift / Day Task"}
              </h3>
              <button type="button" onClick={() => setShowTaskModal(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <input
              required
              value={taskTitle}
              onChange={(e) => setTaskTitle(e.target.value)}
              placeholder="Task title (e.g. Verify S1 order sync job)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="date"
                value={taskDate}
                onChange={(e) => setTaskDate(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
              <select
                value={taskScope}
                onChange={(e) => setTaskScope(e.target.value as "S1" | "S2" | "S3" | "ALL_DAY")}
                className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs bg-white"
              >
                <option value="ALL_DAY">All Day</option>
                <option value="S1">Shift 1 (S1)</option>
                <option value="S2">Shift 2 (S2)</option>
                <option value="S3">Shift 3 (S3)</option>
              </select>
            </div>
            <select
              value={taskEventId}
              onChange={(e) => setTaskEventId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs bg-white"
            >
              <option value="">Link to Major Event (Optional)</option>
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  [{ev.event_date}] {ev.title}
                </option>
              ))}
            </select>
            <RichTextEditor
              value={taskDesc}
              onChange={setTaskDesc}
              placeholder="Task checklist, instructions, or notes..."
              minHeight="100px"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowTaskModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                disabled={saving}
                type="submit"
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
              >
                {editingTaskId ? "Update Task" : "Add Task"}
              </button>
            </div>
          </form>
        </div>
      )}

      {confirmCompleteTask && (
        <TaskCompleteConfirmModal
          task={confirmCompleteTask}
          submitting={saving}
          onCancel={() => setConfirmCompleteTask(null)}
          onConfirm={handleConfirmCompleteTask}
        />
      )}

      {viewEventId !== null && (
        <ReferencePopup
          docType="major_event"
          sourceId={viewEventId}
          onClose={closeEventUrl}
        />
      )}
    </div>
  );
}
