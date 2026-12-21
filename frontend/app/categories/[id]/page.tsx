"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  Edit3,
  Lock,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import RichTextEditor from "@/components/RichTextEditor";
import { TableSkeleton } from "@/components/Skeletons";
import { useAppContext } from "@/context/AppContext";
import { api } from "@/lib/api";
import type { ClusterSummary, SOPDoc, Ticket } from "@/lib/types";

const ENABLE_AI_CAT_SOP = process.env.NEXT_PUBLIC_ENABLE_AI_CATEGORY_SOP !== "false";

export default function CategoryDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const catId = Number(params.id);
  const { setActiveAiContext } = useAppContext();

  const [category, setCategory] = useState<ClusterSummary | null>(null);
  const [aiBusy, setAiBusy] = useState<string | null>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [allTickets, setAllTickets] = useState<Ticket[]>([]);
  const [allSops, setAllSops] = useState<SOPDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [renaming, setRenaming] = useState(false);
  const [renameVal, setRenameVal] = useState("");
  const [addRef, setAddRef] = useState("");
  const [linkSopId, setLinkSopId] = useState("");
  const [showDeleteModal, setShowDeleteModal] = useState(false);

  // Add SOP modal
  const [showAddSop, setShowAddSop] = useState(false);
  const [sopTitle, setSopTitle] = useState("");
  const [sopContent, setSopContent] = useState("");

  const loadCategory = async () => {
    setLoading(true);
    setError(null);
    try {
      const [cat, tks, allTks, sops] = await Promise.all([
        api.getCategoryById(catId),
        api.getCategoryTicketsById(catId),
        api.listTickets(),
        api.listSops(),
      ]);
      setCategory(cat);
      setActiveAiContext({ type: "category", id: cat.id ?? undefined, label: cat.cluster_label });
      setRenameVal(cat.cluster_label);
      setTickets(tks);
      setAllTickets(allTks);
      setAllSops(sops);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load category");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!Number.isFinite(catId)) {
      setError("Invalid category ID");
      setLoading(false);
      return;
    }
    loadCategory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catId]);

  if (loading) return <TableSkeleton rows={5} cols={4} />;
  if (error || !category) {
    return (
      <div className="p-6 bg-white rounded-2xl border border-slate-200 text-sm text-red-600 space-y-2">
        <p>{error || "Category not found"}</p>
        <Link href="/categories" className="text-blue-600 hover:underline text-xs font-semibold">
          ← Back to Categories
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-5xl">
      <Link
        href="/categories"
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:underline"
      >
        <ArrowLeft className="w-3.5 h-3.5" /> Back to Categories &amp; SOPs
      </Link>

      {statusMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex justify-between">
          <span>{statusMsg}</span>
          <button onClick={() => setStatusMsg(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5 flex-1 min-w-0">
            {renaming ? (
              <div className="flex items-center gap-2 max-w-md">
                <input
                  value={renameVal}
                  onChange={(e) => setRenameVal(e.target.value)}
                  className="flex-1 rounded-lg border border-blue-400 px-3 py-1.5 text-sm"
                />
                <button
                  onClick={async () => {
                    if (!renameVal.trim() || renameVal.trim() === category.cluster_label) {
                      setRenaming(false);
                      return;
                    }
                    const nextLabel = renameVal.trim();
                    await api.renameCluster(category.cluster_label, nextLabel);
                    setCategory({ ...category, cluster_label: nextLabel });
                    setActiveAiContext({ type: "category", id: category.id ?? undefined, label: nextLabel });
                    setRenaming(false);
                    setStatusMsg(`Category renamed to "${nextLabel}".`);
                  }}
                  className="p-1.5 rounded-lg bg-blue-600 text-white"
                >
                  <Check className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-lg font-bold text-slate-900">{category.cluster_label}</h1>
                {category.is_locked ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold">
                    <Lock className="w-3 h-3" /> Approved &amp; Locked
                  </span>
                ) : (
                  <span className="px-2.5 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[11px] font-semibold">
                    Not Approved
                  </span>
                )}
              </div>
            )}
            <p className="text-xs text-slate-500">{tickets.length} ticket(s) in this category</p>
          </div>

          {/* All Category Actions */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!category.is_locked && (
              <button
                onClick={async () => {
                  await api.approveCategory(category.cluster_label);
                  setCategory({ ...category, is_locked: true, is_approved: true, pending_count: 0 });
                  setTickets((prev) => prev.map((t) => ({ ...t, category_pending_approval: false })));
                  setStatusMsg("Category approved & locked.");
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold hover:bg-emerald-100"
              >
                <ShieldCheck className="w-3.5 h-3.5" /> Approve &amp; Lock
              </button>
            )}

            {category.has_sop && category.sop_id ? (
              <Link
                href={`/sops/${category.sop_id}?from=category&categoryId=${catId}`}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-800 text-xs font-semibold hover:bg-blue-100"
              >
                <BookOpen className="w-3.5 h-3.5" /> View SOP {!category.sop_approved ? "(Unapproved)" : ""}
              </Link>
            ) : (
              <button
                onClick={() => {
                  setSopTitle(`SOP: ${category.cluster_label}`);
                  setSopContent(
                    `<p><strong>Symptom / Pattern</strong></p><ul>${category.sample_summaries
                      .map((s) => `<li>${s}</li>`)
                      .join("")}</ul><p><strong>Resolution</strong></p><p>Document steps here.</p>`
                  );
                  setShowAddSop(true);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
              >
                <Plus className="w-3.5 h-3.5" /> Create SOP
              </button>
            )}

            <button
              onClick={() => setRenaming(!renaming)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50"
            >
              <Edit3 className="w-3.5 h-3.5" /> Rename
            </button>
            {ENABLE_AI_CAT_SOP && !category.is_locked && (
              <button
                type="button"
                disabled={aiBusy === "rename"}
                onClick={async () => {
                  setAiBusy("rename");
                  setError(null);
                  try {
                    const res = await api.aiSuggestCategoryName(category.cluster_label);
                    setRenameVal(res.suggested_label);
                    setRenaming(true);
                  } catch (e) {
                    setError(e instanceof Error ? e.message : "AI rename failed");
                  } finally {
                    setAiBusy(null);
                  }
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 text-xs font-semibold hover:bg-blue-100 disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" /> {aiBusy === "rename" ? "Suggesting..." : "AI Rename"}
              </button>
            )}
            <button
              onClick={() => setShowDeleteModal(true)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 text-red-700 text-xs font-semibold hover:bg-red-100"
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete
            </button>
          </div>
        </div>

        {/* Link Existing SOP */}
        {!category.has_sop && allSops.length > 0 && (
          <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-600 font-medium">Or link an existing SOP:</span>
            <select
              value={linkSopId}
              onChange={(e) => setLinkSopId(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white"
            >
              <option value="">Select SOP...</option>
              {allSops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!linkSopId}
              onClick={async () => {
                const updatedSop = await api.updateSop(Number(linkSopId), {
                  cluster_label: category.cluster_label,
                });
                setCategory({
                  ...category,
                  has_sop: true,
                  sop_id: updatedSop.id,
                  sop_approved: updatedSop.is_approved,
                });
                setLinkSopId("");
                setStatusMsg("SOP linked to this category.");
              }}
              className="px-3 py-1.5 rounded-lg bg-slate-800 text-white font-semibold disabled:opacity-40"
            >
              Link SOP
            </button>
          </div>
        )}
      </div>

      {/* Tickets in Category */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!addRef.trim()) return;
            const match = allTickets.find(
              (t) => t.reference.toLowerCase() === addRef.trim().toLowerCase()
            );
            if (!match) {
              setError(`Ticket "${addRef.trim()}" not found.`);
              return;
            }
            await api.assignTicketCluster(match.id, category.cluster_label);
            setAddRef("");
            setTickets(await api.getCategoryTicketsById(catId));
          }}
          className="flex gap-2"
        >
          <input
            value={addRef}
            onChange={(e) => setAddRef(e.target.value)}
            placeholder="Add ticket to this category by Reference ID..."
            className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
          />
          <button
            type="submit"
            className="px-3.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
          >
            Add Ticket
          </button>
        </form>

        <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl">
          {tickets.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">No tickets in this category yet.</div>
          ) : (
            tickets.map((t) => (
              <div key={t.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                <Link
                  href={`/tickets/${encodeURIComponent(t.reference)}`}
                  className="text-left min-w-0 flex-1 hover:underline"
                >
                  <span className="font-mono font-semibold text-blue-700 mr-2">#{t.reference}</span>
                  <span className="text-slate-900 font-medium">{t.summary}</span>
                  {t.category_pending_approval && (
                    <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                      Pending Approval
                    </span>
                  )}
                </Link>
                <div className="flex items-center gap-1.5 shrink-0">
                  {t.category_pending_approval && (
                    <button
                      onClick={async () => {
                        await api.approveTicketInCategory(t.id);
                        setTickets((prev) =>
                          prev.map((item) =>
                            item.id === t.id ? { ...item, category_pending_approval: false } : item
                          )
                        );
                      }}
                      className="px-2 py-1 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold"
                    >
                      Approve
                    </button>
                  )}
                  <button
                    onClick={async () => {
                      await api.assignTicketCluster(t.id, null);
                      setTickets((prev) => prev.filter((item) => item.id !== t.id));
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 text-red-600 hover:bg-red-50 text-[11px]"
                  >
                    <Trash2 className="w-3 h-3" /> Exclude
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Create SOP Modal */}
      {showAddSop && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddSop(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const created = await api.createSop({
                title: sopTitle,
                domain_item: "All Incidents",
                category: "INCIDENT",
                cluster_label: category.cluster_label,
                status: "PUBLISHED",
                content: sopContent,
                source_ticket_refs: category.sample_references,
              });
              setCategory({
                ...category,
                has_sop: true,
                sop_id: created.id,
                sop_approved: created.is_approved,
              });
              setShowAddSop(false);
              setStatusMsg("SOP created and linked to this category.");
            }}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl p-6 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-slate-900">Create SOP for Category</h3>
              <div className="flex items-center gap-2">
                {ENABLE_AI_CAT_SOP && (
                  <button
                    type="button"
                    disabled={aiBusy === "sop"}
                    onClick={async () => {
                      setAiBusy("sop");
                      setError(null);
                      try {
                        const draft = await api.aiDraftSop(category.cluster_label);
                        setSopTitle(draft.title);
                        setSopContent(draft.content);
                      } catch (e) {
                        setError(e instanceof Error ? e.message : "AI SOP draft failed");
                      } finally {
                        setAiBusy(null);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700 text-xs font-semibold hover:bg-indigo-100 disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> {aiBusy === "sop" ? "Generating..." : "Generate SOP with AI"}
                  </button>
                )}
                <button type="button" onClick={() => setShowAddSop(false)}>
                  <X className="w-4 h-4 text-slate-500" />
                </button>
              </div>
            </div>
            <input
              required
              value={sopTitle}
              onChange={(e) => setSopTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
            <RichTextEditor value={sopContent} onChange={setSopContent} minHeight="180px" />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddSop(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold"
              >
                Publish SOP
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Category Modal */}
      {showDeleteModal && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowDeleteModal(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="bg-white rounded-2xl border border-red-200 shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-semibold text-slate-900">Delete Category?</h3>
                <p className="text-xs text-slate-600 mt-1">
                  Deleting <strong>{category.cluster_label}</strong> unlinks its tickets back to
                  Uncategorized.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowDeleteModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  await api.deleteCategory(category.cluster_label);
                  router.push("/categories");
                }}
                className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-semibold"
              >
                Delete Category
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
