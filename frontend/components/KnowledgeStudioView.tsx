"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Loader2, Sparkles, Trash2, Upload } from "lucide-react";
import { api } from "@/lib/api";
import type { SearchMode } from "@/lib/types";

interface KnowledgeStudioViewProps {
  onClearedDatabase?: () => void;
}

export default function KnowledgeStudioView({
  onClearedDatabase,
}: KnowledgeStudioViewProps) {
  const [stats, setStats] = useState<{
    total_tickets: number;
    closed_tickets: number;
    closed_incidents: number;
    uncategorized_closed_incidents: number;
    open_tickets: number;
  } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number; phase: string } | null>(null);
  const [clustering, setClustering] = useState(false);
  const [catMode, setCatMode] = useState<SearchMode>("hybrid");
  const [simThreshold, setSimThreshold] = useState(0.7);
  const [semWeight, setSemWeight] = useState(0.7);
  const [kwWeight, setKwWeight] = useState(0.3);
  const [minClusterSize, setMinClusterSize] = useState(2);
  const [showClearModal, setShowClearModal] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    setStats(await api.getKnowledgeStats());
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleBulkDumpUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setError(null);
    setStatusMsg(null);
    setImportProgress({ done: 0, total: 1, phase: "Parsing export file..." });
    try {
      const parsed = await api.parseIfsFile(file, "HISTORICAL_DUMP");
      const total = parsed.total_rows;
      const BATCH_SIZE = 25;
      let totalCreated = 0;
      let totalUpdated = 0;

      for (let i = 0; i < total; i += BATCH_SIZE) {
        const chunk = parsed.rows.slice(i, i + BATCH_SIZE);
        const isLast = i + BATCH_SIZE >= total;
        setImportProgress({
          done: i,
          total,
          phase: `Importing & indexing tickets ${i + 1}–${Math.min(total, i + chunk.length)} of ${total}...`,
        });
        const res = await api.importIfsBatch({
          filename: parsed.filename,
          import_mode: "HISTORICAL_DUMP",
          rows: chunk,
          record_history: isLast,
          total_rows_overall: total,
        });
        totalCreated += res.created_count;
        totalUpdated += res.updated_count;
      }

      setImportProgress({ done: total, total, phase: "Complete" });
      setStatusMsg(
        `Imported ${total} historical tickets (${totalCreated} new, ${totalUpdated} updated) and indexed into vector store.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Historical dump import failed");
    } finally {
      setUploading(false);
      setTimeout(() => setImportProgress(null), 1500);
      e.target.value = "";
    }
  };

  const handleClearDatabase = async () => {
    setClearing(true);
    setError(null);
    try {
      const res = await api.clearAllTickets();
      setShowClearModal(false);
      setStatusMsg(
        `Cleared ${res.deleted_tickets} ticket(s) and all ticket logs/vectors from the database.`
      );
      await loadData();
      onClearedDatabase?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear database");
    } finally {
      setClearing(false);
    }
  };

  const handleRunCategorizer = async () => {
    setClustering(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await api.runClustering({
        mode: catMode,
        similarity_threshold: simThreshold,
        semantic_weight: semWeight,
        keyword_weight: kwWeight,
        min_cluster_size: minClusterSize,
      });
      setStatusMsg(
        `Categorizer complete: ${res.length} categories active (locked categories & SOPs preserved). View them in Categories & SOPs.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Categorization failed");
    } finally {
      setClustering(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Knowledge &amp; Bulk Import</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            One-time historical ticket dump import, vector indexing, and semantic categorizer settings.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="cursor-pointer inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50">
            <Upload className="w-3.5 h-3.5" />
            {uploading ? "Indexing Dump..." : "Import Historical Dump"}
            <input
              type="file"
              accept=".csv,.xlsx,.xlsm"
              onChange={handleBulkDumpUpload}
              className="hidden"
            />
          </label>
          <button
            onClick={() => setShowClearModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-red-300 bg-red-50 text-red-700 text-xs font-semibold hover:bg-red-100"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear Database
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium">
          {statusMsg}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
          {error}
        </div>
      )}
      {importProgress && (
        <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-blue-900">
            <span className="inline-flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
              {importProgress.phase}
            </span>
            <span>
              {importProgress.total > 0
                ? `${Math.round((importProgress.done / importProgress.total) * 100)}%`
                : "0%"}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-blue-100 overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all duration-300"
              style={{
                width: `${
                  importProgress.total > 0
                    ? Math.min(100, Math.round((importProgress.done / importProgress.total) * 100))
                    : 10
                }%`,
              }}
            />
          </div>
        </div>
      )}
      {clustering && (
        <div className="p-3.5 rounded-xl bg-indigo-50 border border-indigo-200 text-xs font-medium text-indigo-800 flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
          <span>Categorizing closed incidents (reusing stored vectors &amp; preserving locked categories)...</span>
        </div>
      )}

      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-xs">
            <span className="text-[11px] text-slate-500 font-medium">Total Tickets in DB</span>
            <div className="text-xl font-bold text-slate-900 mt-0.5">{stats.total_tickets}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-xs">
            <span className="text-[11px] text-slate-500 font-medium">Closed Tickets (All)</span>
            <div className="text-xl font-bold text-emerald-700 mt-0.5">{stats.closed_tickets}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-xs">
            <span className="text-[11px] text-slate-500 font-medium">Closed Incidents (Categorizable)</span>
            <div className="text-xl font-bold text-blue-700 mt-0.5">{stats.closed_incidents}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-xs">
            <span className="text-[11px] text-slate-500 font-medium">Uncategorized Closed</span>
            <div className="text-xl font-bold text-slate-700 mt-0.5">
              {stats.uncategorized_closed_incidents}
            </div>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-blue-600" /> Incident Categorizer Settings
            </h3>
            <p className="text-xs text-slate-500">
              Locked/approved categories and their SOPs are preserved; new matching tickets are queued for approval.
            </p>
          </div>
          <button
            onClick={handleRunCategorizer}
            disabled={clustering}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {clustering ? "Categorizing..." : "Run Categorizer"}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <div>
            <label className="block text-slate-600 font-medium mb-1">Mode</label>
            <select
              value={catMode}
              onChange={(e) => setCatMode(e.target.value as SearchMode)}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white"
            >
              <option value="hybrid">Hybrid (Semantic + Keyword)</option>
              <option value="semantic">Semantic Only</option>
              <option value="keyword">Keyword Only (TF-IDF)</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-600 font-medium mb-1">
              Similarity Threshold ({(simThreshold * 100).toFixed(0)}%)
            </label>
            <input
              type="range"
              min="0.40"
              max="0.92"
              step="0.02"
              value={simThreshold}
              onChange={(e) => setSimThreshold(Number(e.target.value))}
              className="w-full accent-blue-600"
            />
          </div>
          <div>
            <label className="block text-slate-600 font-medium mb-1">
              Semantic Weight ({semWeight.toFixed(2)})
            </label>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              disabled={catMode !== "hybrid"}
              value={semWeight}
              onChange={(e) => setSemWeight(Number(e.target.value))}
              className="w-full accent-blue-600 disabled:opacity-40"
            />
          </div>
          <div>
            <label className="block text-slate-600 font-medium mb-1">
              Keyword Weight ({kwWeight.toFixed(2)})
            </label>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              disabled={catMode !== "hybrid"}
              value={kwWeight}
              onChange={(e) => setKwWeight(Number(e.target.value))}
              className="w-full accent-blue-600 disabled:opacity-40"
            />
          </div>
          <div>
            <label className="block text-slate-600 font-medium mb-1">Min Group Size</label>
            <select
              value={minClusterSize}
              onChange={(e) => setMinClusterSize(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white"
            >
              <option value={1}>1 (Include singletons)</option>
              <option value={2}>2+ (Keep unrelated separate)</option>
              <option value={3}>3+ (Strict patterns only)</option>
            </select>
          </div>
        </div>
      </div>

      {showClearModal && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowClearModal(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="bg-white rounded-2xl border border-red-200 shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-full bg-red-100 text-red-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Clear All Tickets from Database?
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  <strong>Warning:</strong> This will permanently remove <strong>all tickets</strong>,{" "}
                  <strong>investigation logs</strong>, <strong>import history</strong>, and{" "}
                  <strong>ticket vector embeddings</strong> from the tool.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowClearModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={handleClearDatabase}
                className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50"
              >
                {clearing ? "Clearing..." : "Yes, Remove All Tickets"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
