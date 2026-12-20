"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Edit3,
  Layers,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import RichTextEditor, { RichContent } from "@/components/RichTextEditor";
import { TableSkeleton } from "@/components/Skeletons";
import { api } from "@/lib/api";
import type { ClusterSummary, SOPDoc } from "@/lib/types";

function SopDetailInner() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const sopId = Number(params.id);

  const fromCategoryId = searchParams.get("categoryId");
  const backHref =
    searchParams.get("from") === "category" && fromCategoryId
      ? `/categories/${fromCategoryId}`
      : "/categories?tab=sops";
  const backLabel =
    searchParams.get("from") === "category" && fromCategoryId
      ? "Back to Category"
      : "Back to Categories & SOPs";

  const [sop, setSop] = useState<SOPDoc | null>(null);
  const [clusters, setClusters] = useState<ClusterSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [showEdit, setShowEdit] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editCluster, setEditCluster] = useState("");
  const [editRefs, setEditRefs] = useState("");
  const [editContent, setEditContent] = useState("");
  const [showDelete, setShowDelete] = useState(false);

  const loadSop = async () => {
    setLoading(true);
    try {
      const [doc, cls] = await Promise.all([api.getSop(sopId), api.listClusters()]);
      setSop(doc);
      setClusters(cls);
      setEditTitle(doc.title);
      setEditCluster(doc.cluster_label || "");
      try {
        const parsed = JSON.parse(doc.source_ticket_refs);
        setEditRefs(Array.isArray(parsed) ? parsed.join(", ") : "");
      } catch {
        setEditRefs("");
      }
      setEditContent(doc.content);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load SOP");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!Number.isFinite(sopId)) {
      setError("Invalid SOP ID");
      setLoading(false);
      return;
    }
    loadSop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sopId]);

  if (loading) return <TableSkeleton rows={5} cols={3} />;
  if (error || !sop) {
    return (
      <div className="p-6 bg-white rounded-2xl border border-slate-200 text-sm text-red-600 space-y-2">
        <p>{error || "SOP not found"}</p>
        <Link href={backHref} className="text-blue-600 hover:underline text-xs font-semibold">
          ← {backLabel}
        </Link>
      </div>
    );
  }

  let parsedRefs: string[] = [];
  try {
    const arr = JSON.parse(sop.source_ticket_refs);
    if (Array.isArray(arr)) parsedRefs = arr.map(String).filter(Boolean);
  } catch {
    parsedRefs = [];
  }

  const linkedClusterObj = clusters.find((c) => c.cluster_label === sop.cluster_label);

  return (
    <div className="space-y-5 max-w-5xl">
      <Link
        href={backHref}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:underline"
      >
        <ArrowLeft className="w-3.5 h-3.5" /> {backLabel}
      </Link>

      {statusMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex justify-between">
          <span>{statusMsg}</span>
          <button onClick={() => setStatusMsg(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header Card (matching Category Detail View) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4 overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5 flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <BookOpen className="w-5 h-5 text-blue-600 shrink-0" />
              <h1 className="text-lg font-bold text-slate-900 break-words">{sop.title}</h1>
              {sop.is_approved ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold">
                  <CheckCircle2 className="w-3 h-3" /> Approved
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[11px] font-semibold">
                  Not Approved
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Last updated: {new Date(sop.updated_at).toLocaleString()}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!sop.is_approved && (
              <button
                onClick={async () => {
                  const updated = await api.approveSop(sop.id);
                  setSop(updated);
                  setStatusMsg("SOP approved.");
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold hover:bg-emerald-100"
              >
                <ShieldCheck className="w-3.5 h-3.5" /> Approve SOP
              </button>
            )}
            <button
              onClick={() => setShowEdit(true)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50"
            >
              <Edit3 className="w-3.5 h-3.5" /> Edit
            </button>
            <button
              onClick={() => setShowDelete(true)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 text-red-700 text-xs font-semibold hover:bg-red-100"
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-slate-200 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
            <span className="text-slate-500 block mb-1">Linked Category</span>
            {linkedClusterObj?.id ? (
              <Link
                href={`/categories/${linkedClusterObj.id}`}
                className="inline-flex items-center gap-1.5 font-semibold text-blue-700 hover:underline"
              >
                <Layers className="w-3.5 h-3.5" /> {sop.cluster_label}
              </Link>
            ) : (
              <span className="font-semibold text-slate-800">
                {sop.cluster_label || "Standalone / Unlinked"}
              </span>
            )}
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
            <span className="text-slate-500 block mb-1">Linked Tickets</span>
            {parsedRefs.length === 0 ? (
              <span className="text-slate-500 italic">None</span>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {parsedRefs.map((ref) => (
                  <Link
                    key={ref}
                    href={`/tickets/${encodeURIComponent(ref)}`}
                    className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-mono font-semibold hover:underline"
                  >
                    #{ref}
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* SOP Content Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3 overflow-hidden">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Standard Operating Procedure
        </h2>
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-sm">
          <RichContent html={sop.content} />
        </div>
      </div>

      {showEdit && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowEdit(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const refs = editRefs
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              const updated = await api.updateSop(sop.id, {
                title: editTitle,
                cluster_label: editCluster || "",
                content: editContent,
                source_ticket_refs: refs,
              });
              setSop(updated);
              setShowEdit(false);
              setStatusMsg("SOP updated and re-indexed.");
            }}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl p-6 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Edit SOP</h3>
              <button type="button" onClick={() => setShowEdit(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <input
              required
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={editCluster}
                onChange={(e) => setEditCluster(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                <option value="">No Category (Standalone)</option>
                {clusters.map((c, i) => (
                  <option key={`${c.cluster_label}-${i}`} value={c.cluster_label}>
                    {c.cluster_label}
                  </option>
                ))}
              </select>
              <input
                value={editRefs}
                onChange={(e) => setEditRefs(e.target.value)}
                placeholder="Linked Ticket Refs (comma separated)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <RichTextEditor value={editContent} onChange={setEditContent} minHeight="200px" />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowEdit(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {showDelete && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowDelete(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="bg-white rounded-2xl border border-red-200 shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-semibold text-slate-900">Delete SOP?</h3>
                <p className="text-xs text-slate-600 mt-1">
                  Are you sure you want to permanently delete <strong>{sop.title}</strong>?
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowDelete(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  await api.deleteSop(sop.id);
                  router.push(backHref);
                }}
                className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-semibold"
              >
                Delete SOP
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function SopDetailPage() {
  return (
    <Suspense fallback={<TableSkeleton rows={5} cols={3} />}>
      <SopDetailInner />
    </Suspense>
  );
}
