"use client";

import { CheckCircle2, X } from "lucide-react";
import type { ShiftTask } from "@/lib/types";

interface TaskCompleteConfirmModalProps {
  task: ShiftTask;
  onConfirm: () => void;
  onCancel: () => void;
  submitting?: boolean;
}

export default function TaskCompleteConfirmModal({
  task,
  onConfirm,
  onCancel,
  submitting = false,
}: TaskCompleteConfirmModalProps) {
  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-full bg-blue-50 text-blue-600 shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Mark Task as Complete?
              </h3>
              <p className="text-xs font-medium text-slate-800 mt-1">&ldquo;{task.title}&rdquo;</p>
              <p className="text-xs text-slate-600 mt-2 leading-relaxed">
                Once marked complete, this task cannot be undone from the user view and will be
                removed from your active list (it remains archived for the Admin portal).
              </p>
            </div>
          </div>
          <button onClick={onCancel} className="text-slate-400 hover:text-slate-600">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={onConfirm}
            className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
          >
            {submitting ? "Completing..." : "Mark Complete & Remove"}
          </button>
        </div>
      </div>
    </div>
  );
}
