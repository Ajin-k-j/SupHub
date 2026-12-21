"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Edit3,
  Layers,
  Lock,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

const ENABLE_AI_CAT_SOP = process.env.NEXT_PUBLIC_ENABLE_AI_CATEGORY_SOP !== "false";
import { useAppContext } from "@/context/AppContext";
import { api } from "@/lib/api";
import type { ClusterSummary, SOPDoc, Ticket } from "@/lib/types";
import ReferencePopup from "./ReferencePopup";
import RichTextEditor from "./RichTextEditor";
import { CardGridSkeleton } from "./Skeletons";

export default function CategoriesView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [subTab, setSubTab] = useState<"categories" | "sops">("categories");
  const [loading, setLoading] = useState(true);
  const [clusters, setClusters] = useState<ClusterSummary[]>([]);
  const [sops, setSops] = useState<SOPDoc[]>([]);
  const [uncategorized, setUncategorized] = useState<Ticket[]>([]);
  const [allTickets, setAllTickets] = useState<Ticket[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Category actions
  const [showCreateCat, setShowCreateCat] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [renamingCluster, setRenamingCluster] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [selectedCluster, setSelectedCluster] = useState<ClusterSummary | null>(null);
  const [clusterTickets, setClusterTickets] = useState<Ticket[]>([]);
  const [addTicketRef, setAddTicketRef] = useState("");
  const [deleteCatTarget, setDeleteCatTarget] = useState<string | null>(null);

  // Uncategorized ticket assignment
  const [assignChoice, setAssignChoice] = useState<Record<number, string>>({});
  const [newCatInput, setNewCatInput] = useState<Record<number, string>>({});

  // SOP Modal state (Create or Edit — linked to Category OR individual ticket(s))
  const [showSopModal, setShowSopModal] = useState(false);
  const [editingSopId, setEditingSopId] = useState<number | null>(null);
  const [sopTitle, setSopTitle] = useState("");
  const [sopDomain, setSopDomain] = useState("");
  const [sopCluster, setSopCluster] = useState<string>("");
  const [sopRefInput, setSopRefInput] = useState("");
  const [sopContent, setSopContent] = useState("");
  const [deleteSopTarget, setDeleteSopTarget] = useState<SOPDoc | null>(null);
  const [aiBusyLabel, setAiBusyLabel] = useState<string | null>(null);

  const { setActiveAiContext } = useAppContext();
  const [sopModalId, setSopModalId] = useState<number | null>(null);
  const [popupRef, setPopupRef] = useState<{
    docType: "ticket" | "sop";
    sourceId: number;
  } | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const [cls, docList, tks, uncat] = await Promise.all([
        api.listClusters(),
        api.listSops(),
        api.listTickets(),
        api.getUncategorizedTickets(),
      ]);
      setClusters(cls);
      setSops(docList);
      setAllTickets(tks);
      setUncategorized(uncat);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  // Sync URL ?tab=sops and ?category=... on initial load; handle browser back via popstate
  useEffect(() => {
    const tabParam = searchParams.get("tab");
    if (tabParam === "sops") setSubTab("sops");

    const catParam = searchParams.get("category");
    if (catParam && clusters.length > 0) {
      const found = clusters.find((c) => c.cluster_label === catParam);
      if (found && selectedCluster?.cluster_label !== found.cluster_label) {
        setSelectedCluster(found);
        api.getClusterTickets(found.cluster_label).then(setClusterTickets);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, clusters]);

  useEffect(() => {
    const onPopState = () => {
      if (window.location.pathname === "/categories") {
        setSelectedCluster(null);
        setSopModalId(null);
        setActiveAiContext(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [setActiveAiContext]);

  const handleAiRenameCategory = async (c: ClusterSummary) => {
    setAiBusyLabel(`rename:${c.cluster_label}`);
    setError(null);
    try {
      const res = await api.aiSuggestCategoryName(c.cluster_label);
      setRenamingCluster(c.cluster_label);
      setRenameValue(res.suggested_label);
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI rename failed");
    } finally {
      setAiBusyLabel(null);
    }
  };

  const handleAiGenerateSop = async (c: ClusterSummary) => {
    setAiBusyLabel(`sop:${c.cluster_label}`);
    setError(null);
    try {
      const draft = await api.aiDraftSop(c.cluster_label);
      setEditingSopId(null);
      setSopTitle(draft.title);
      setSopDomain(draft.domain_item);
      setSopCluster(draft.cluster_label);
      setSopRefInput(draft.source_ticket_refs.join(", "));
      setSopContent(draft.content);
      setShowSopModal(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI SOP draft failed");
    } finally {
      setAiBusyLabel(null);
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    setError(null);
    try {
      await api.createCategory(newCatName.trim(), false);
      setNewCatName("");
      setShowCreateCat(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create category");
    }
  };

  const handleApproveCategory = async (clusterLabel: string) => {
    await api.approveCategory(clusterLabel);
    setClusters((prev) =>
      prev.map((c) =>
        c.cluster_label === clusterLabel
          ? { ...c, is_locked: true, is_approved: true, pending_count: 0 }
          : c
      )
    );
    setStatusMsg(`Category "${clusterLabel}" approved & locked. Future re-runs will preserve it.`);
  };

  const handleDeleteCategory = async () => {
    if (!deleteCatTarget) return;
    const target = deleteCatTarget;
    await api.deleteCategory(target);
    setDeleteCatTarget(null);
    setClusters((prev) => prev.filter((c) => c.cluster_label !== target));
    setUncategorized(await api.getUncategorizedTickets());
    setStatusMsg("Category deleted and tickets unlinked.");
  };

  const handleRenameCluster = async (oldLabel: string) => {
    if (!renameValue.trim() || renameValue.trim() === oldLabel) {
      setRenamingCluster(null);
      return;
    }
    const newLbl = renameValue.trim();
    await api.renameCluster(oldLabel, newLbl);
    setRenamingCluster(null);
    setClusters((prev) =>
      prev.map((c) => (c.cluster_label === oldLabel ? { ...c, cluster_label: newLbl } : c))
    );
    if (selectedCluster?.cluster_label === oldLabel) {
      setSelectedCluster({ ...selectedCluster, cluster_label: newLbl });
    }
  };

  const openClusterTickets = async (c: ClusterSummary) => {
    setSelectedCluster(c);
    setActiveAiContext({ type: "category", id: c.id ?? undefined, label: c.cluster_label });
    const targetUrl = c.id
      ? `/categories/${c.id}`
      : `/categories?category=${encodeURIComponent(c.cluster_label)}`;
    window.history.pushState(null, "", targetUrl);
    setClusterTickets(
      c.id ? await api.getCategoryTicketsById(c.id) : await api.getClusterTickets(c.cluster_label)
    );
  };

  const closeClusterModal = () => {
    setSelectedCluster(null);
    setActiveAiContext(null);
    window.history.pushState(null, "", subTab === "sops" ? "/categories?tab=sops" : "/categories");
  };

  const openSopInPlace = (s: SOPDoc) => {
    setSopModalId(s.id);
    setActiveAiContext({ type: "sop", id: s.id, label: s.title });
    window.history.pushState(null, "", `/sops/${s.id}`);
  };

  const closeSopInPlace = () => {
    setSopModalId(null);
    setActiveAiContext(null);
    window.history.pushState(null, "", "/categories?tab=sops");
  };

  const handleExcludeTicket = async (ticketId: number) => {
    await api.assignTicketCluster(ticketId, null);
    if (selectedCluster) {
      setClusterTickets(await api.getClusterTickets(selectedCluster.cluster_label));
    }
    await loadData();
  };

  const handleApproveTicketInCat = async (ticketId: number) => {
    await api.approveTicketInCategory(ticketId);
    if (selectedCluster) {
      setClusterTickets(await api.getClusterTickets(selectedCluster.cluster_label));
    }
    await loadData();
  };

  const handleAddTicketToCluster = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCluster || !addTicketRef.trim()) return;
    const match = allTickets.find(
      (t) => t.reference.toLowerCase() === addTicketRef.trim().toLowerCase()
    );
    if (!match) {
      setError(`Ticket reference "${addTicketRef.trim()}" not found.`);
      return;
    }
    await api.assignTicketCluster(match.id, selectedCluster.cluster_label);
    setAddTicketRef("");
    setError(null);
    setClusterTickets(await api.getClusterTickets(selectedCluster.cluster_label));
    await loadData();
  };

  const openNewSopModal = (opts?: { cluster?: ClusterSummary; ticket?: Ticket }) => {
    setEditingSopId(null);
    if (opts?.cluster) {
      setSopTitle(`SOP: ${opts.cluster.cluster_label}`);
      setSopDomain(opts.cluster.domain_item);
      setSopCluster(opts.cluster.cluster_label);
      setSopRefInput(opts.cluster.sample_references.join(", "));
      setSopContent(
        `<p><strong>Symptom / Issue Pattern</strong></p><ul>${opts.cluster.sample_summaries
          .map((s) => `<li>${s}</li>`)
          .join("")}</ul><p><strong>Investigation &amp; Resolution</strong></p><p>Document steps here.</p>`
      );
    } else if (opts?.ticket) {
      setSopTitle(`SOP: #${opts.ticket.reference} — ${opts.ticket.summary}`);
      setSopDomain(opts.ticket.item_name);
      setSopCluster("");
      setSopRefInput(opts.ticket.reference);
      setSopContent(
        `<p><strong>Issue</strong>: ${opts.ticket.summary}</p><p><strong>Resolution</strong></p><p>Document steps here.</p>`
      );
    } else {
      setSopTitle("");
      setSopDomain("");
      setSopCluster("");
      setSopRefInput("");
      setSopContent("");
    }
    setShowSopModal(true);
  };

  const openEditSopModal = (s: SOPDoc) => {
    setEditingSopId(s.id);
    setSopTitle(s.title);
    setSopDomain(s.domain_item);
    setSopCluster(s.cluster_label || "");
    try {
      const parsed = JSON.parse(s.source_ticket_refs);
      setSopRefInput(Array.isArray(parsed) ? parsed.join(", ") : "");
    } catch {
      setSopRefInput("");
    }
    setSopContent(s.content);
    setShowSopModal(true);
  };

  const handleSaveSop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sopTitle.trim() || !sopContent.trim()) return;
    const refs = sopRefInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    if (editingSopId) {
      await api.updateSop(editingSopId, {
        title: sopTitle,
        domain_item: sopDomain,
        cluster_label: sopCluster || "",
        content: sopContent,
        status: "PUBLISHED",
        source_ticket_refs: refs,
      });
      setStatusMsg("SOP updated and re-indexed.");
    } else {
      await api.createSop({
        title: sopTitle,
        domain_item: sopDomain,
        category: "INCIDENT",
        cluster_label: sopCluster || null,
        status: "PUBLISHED",
        content: sopContent,
        source_ticket_refs: refs,
      });
      setStatusMsg("SOP created (marked Not Approved until Lead/Admin approves).");
    }
    setShowSopModal(false);
    await loadData();
  };

  return (
    <div className="space-y-6">
      {/* Header with Toggle */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 text-xs font-semibold">
            <button
              onClick={() => setSubTab("categories")}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg transition ${
                subTab === "categories"
                  ? "bg-white text-blue-700 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Layers className="w-3.5 h-3.5" /> Categories ({clusters.length})
            </button>
            <button
              onClick={() => setSubTab("sops")}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg transition ${
                subTab === "sops"
                  ? "bg-white text-blue-700 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" /> SOPs ({sops.length})
            </button>
          </div>

          <div className="flex items-center gap-2">
            {subTab === "categories" && (
              <button
                onClick={() => setShowCreateCat(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Plus className="w-3.5 h-3.5" /> Create Category
              </button>
            )}
            <button
              onClick={() => openNewSopModal()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
            >
              <Plus className="w-3.5 h-3.5" /> Create SOP
            </button>
          </div>
        </div>
        <p className="text-xs text-slate-500">
          {subTab === "categories"
            ? "Approve & lock categories so re-running categorization preserves your work and SOP links."
            : "Create, edit, approve, and link SOPs to categories or individual standalone tickets."}
        </p>
      </div>

      {statusMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex justify-between">
          <span>{statusMsg}</span>
          <button onClick={() => setStatusMsg(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {subTab === "categories" && (
        <>
          {loading ? (
            <CardGridSkeleton count={4} />
          ) : clusters.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500">
              No categories yet. Click <strong>Create Category</strong> or run the categorizer in{" "}
              <strong>Knowledge &amp; Bulk Import</strong>.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {clusters.map((c, idx) => (
                <div
                  key={`${c.cluster_label}-${idx}`}
                  className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    {renamingCluster === c.cluster_label ? (
                      <div className="flex items-center gap-1.5 flex-1">
                        <input
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          className="flex-1 rounded border border-blue-400 px-2 py-1 text-xs"
                        />
                        <button
                          onClick={() => handleRenameCluster(c.cluster_label)}
                          className="p-1 rounded bg-blue-600 text-white"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          onClick={() => openClusterTickets(c)}
                          className="text-sm font-semibold text-blue-700 hover:underline text-left"
                        >
                          {c.cluster_label}
                        </button>
                        <button
                          onClick={() => {
                            setRenamingCluster(c.cluster_label);
                            setRenameValue(c.cluster_label);
                          }}
                          className="text-slate-400 hover:text-slate-700"
                          title="Rename category"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-semibold">
                          {c.ticket_count} tickets
                        </span>
                        {c.is_locked ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-semibold">
                            <Lock className="w-2.5 h-2.5" /> Approved &amp; Locked
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[10px] font-semibold">
                            Not Approved
                          </span>
                        )}
                        {c.pending_count > 0 && (
                          <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-semibold">
                            {c.pending_count} pending approval
                          </span>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {ENABLE_AI_CAT_SOP && !c.is_locked && (
                        <button
                          type="button"
                          disabled={aiBusyLabel === `rename:${c.cluster_label}`}
                          onClick={() => void handleAiRenameCategory(c)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-semibold hover:bg-blue-100 disabled:opacity-50"
                          title="Suggest a clean category name with AI"
                        >
                          <Sparkles className="w-3 h-3" />
                          {aiBusyLabel === `rename:${c.cluster_label}` ? "..." : "AI Rename"}
                        </button>
                      )}
                      {!c.is_locked && (
                        <button
                          onClick={() => handleApproveCategory(c.cluster_label)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold hover:bg-emerald-100"
                          title="Approve & lock category"
                        >
                          <ShieldCheck className="w-3 h-3" /> Approve
                        </button>
                      )}
                      {c.has_sop && c.sop_id ? (
                        <button
                          onClick={() =>
                            router.push(
                              c.id
                                ? `/sops/${c.sop_id}?from=category&categoryId=${c.id}`
                                : `/sops/${c.sop_id}`
                            )
                          }
                          className="px-2 py-1 rounded-lg bg-emerald-100 text-emerald-800 hover:bg-emerald-200 text-[11px] font-semibold"
                        >
                          SOP Linked {!c.sop_approved ? "(Unapproved)" : ""}
                        </button>
                      ) : (
                        <>
                          {ENABLE_AI_CAT_SOP && (
                            <button
                              type="button"
                              disabled={aiBusyLabel === `sop:${c.cluster_label}`}
                              onClick={() => void handleAiGenerateSop(c)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700 text-[11px] font-semibold hover:bg-indigo-100 disabled:opacity-50"
                              title="Generate SOP draft from cluster tickets with AI"
                            >
                              <Sparkles className="w-3 h-3" />
                              {aiBusyLabel === `sop:${c.cluster_label}` ? "Drafting..." : "AI SOP"}
                            </button>
                          )}
                          <button
                            onClick={() => openNewSopModal({ cluster: c })}
                            className="px-2 py-1 rounded-lg border border-slate-300 bg-white text-slate-700 text-[11px] font-semibold hover:bg-slate-50"
                          >
                            + Add SOP
                          </button>
                        </>
                      )}
                      <button
                        onClick={() => setDeleteCatTarget(c.cluster_label)}
                        className="p-1 text-slate-400 hover:text-red-600"
                        title="Delete category"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <p className="text-xs text-slate-600 truncate">
                    {c.sample_summaries[0] || "No tickets yet."}
                  </p>
                  {c.sample_references.length > 0 && (
                    <div className="text-[10px] text-slate-400 font-mono">
                      Refs: {c.sample_references.join(", ")}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Uncategorized / Independent Closed Incidents */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Uncategorized / Standalone Closed Incidents ({uncategorized.length})
              </h3>
              <p className="text-xs text-slate-500">
                Assign to an existing category, create a new category, or attach an individual SOP directly.
              </p>
            </div>
            {uncategorized.length === 0 ? (
              <p className="text-xs text-slate-500">All closed incidents are categorized.</p>
            ) : (
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl max-h-[420px] overflow-y-auto">
                {uncategorized.map((t) => (
                  <div
                    key={t.id}
                    className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs bg-white"
                  >
                    <button
                      onClick={() => setPopupRef({ docType: "ticket", sourceId: t.id })}
                      className="text-left min-w-0 flex-1 hover:underline"
                    >
                      <span className="font-mono font-semibold text-blue-700 mr-2">
                        #{t.reference}
                      </span>
                      <span className="text-slate-900 font-medium">{t.summary}</span>
                    </button>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => openNewSopModal({ ticket: t })}
                        className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 text-[11px] font-semibold hover:bg-slate-50"
                      >
                        + Add SOP
                      </button>
                      {clusters.length > 0 && (
                        <>
                          <select
                            value={assignChoice[t.id] || ""}
                            onChange={(e) =>
                              setAssignChoice((prev) => ({ ...prev, [t.id]: e.target.value }))
                            }
                            className="rounded border border-slate-300 px-2 py-1 text-[11px] bg-white max-w-40"
                          >
                            <option value="">Add to category...</option>
                            {clusters.map((c, i) => (
                              <option key={`${c.cluster_label}-${i}`} value={c.cluster_label}>
                                {c.cluster_label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={!assignChoice[t.id]}
                            onClick={async () => {
                              await api.assignTicketCluster(t.id, assignChoice[t.id]);
                              await loadData();
                            }}
                            className="px-2 py-1 rounded bg-blue-600 text-white text-[11px] font-semibold disabled:opacity-40"
                          >
                            Add
                          </button>
                        </>
                      )}
                      <input
                        value={newCatInput[t.id] || ""}
                        onChange={(e) =>
                          setNewCatInput((prev) => ({ ...prev, [t.id]: e.target.value }))
                        }
                        placeholder="New category..."
                        className="rounded border border-slate-300 px-2 py-1 text-[11px] w-28"
                      />
                      <button
                        type="button"
                        disabled={!(newCatInput[t.id] || "").trim()}
                        onClick={async () => {
                          const label = (newCatInput[t.id] || "").trim();
                          if (!label) return;
                          await api.assignTicketCluster(t.id, label);
                          setNewCatInput((prev) => ({ ...prev, [t.id]: "" }));
                          await loadData();
                        }}
                        className="px-2 py-1 rounded border border-blue-300 bg-blue-50 text-blue-700 text-[11px] font-semibold disabled:opacity-40"
                      >
                        + Create
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {subTab === "sops" && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <BookOpen className="w-4 h-4 text-blue-600" /> SOP Library ({sops.length})
          </h3>
          {loading ? (
            <CardGridSkeleton count={4} />
          ) : sops.length === 0 ? (
            <p className="text-xs text-slate-500">
              No SOPs created yet. Click <strong>Create SOP</strong> above or attach one to any category or standalone ticket.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {sops.map((s) => (
                <div
                  key={s.id}
                  className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 hover:border-blue-300 flex items-center justify-between gap-2 transition overflow-hidden"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <button
                      onClick={() => openSopInPlace(s)}
                      className="text-xs font-semibold text-blue-700 hover:underline text-left truncate block w-full"
                      title={s.title}
                    >
                      {s.title}
                    </button>
                    <div className="flex items-center gap-1.5">
                      {s.is_approved ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-semibold">
                          <CheckCircle2 className="w-2.5 h-2.5" /> Approved
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[10px] font-semibold">
                          Not Approved
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {!s.is_approved && (
                      <button
                        onClick={async () => {
                          const updated = await api.approveSop(s.id);
                          setSops((prev) => prev.map((item) => (item.id === s.id ? updated : item)));
                        }}
                        className="p-1 text-emerald-600 hover:text-emerald-800"
                        title="Approve SOP"
                      >
                        <ShieldCheck className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      onClick={() => openEditSopModal(s)}
                      className="p-1 text-slate-400 hover:text-blue-600"
                      title="Edit SOP"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => setDeleteSopTarget(s)}
                      className="p-1 text-slate-400 hover:text-red-600"
                      title="Delete SOP"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Category Tickets Modal */}
      {selectedCluster && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) closeClusterModal();
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[85vh] flex flex-col">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 rounded-t-2xl flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Category: {selectedCluster.cluster_label}
                </h3>
                <p className="text-[11px] text-slate-500">
                  {clusterTickets.length} ticket(s) · {selectedCluster.is_locked ? "Approved & Locked" : "Not Approved"}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                {!selectedCluster.is_locked && (
                  <button
                    onClick={() => handleApproveCategory(selectedCluster.cluster_label)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold hover:bg-emerald-100"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" /> Approve
                  </button>
                )}
                <button
                  onClick={() => {
                    setRenamingCluster(selectedCluster.cluster_label);
                    setRenameValue(selectedCluster.cluster_label);
                    closeClusterModal();
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-100"
                >
                  <Edit3 className="w-3.5 h-3.5" /> Rename
                </button>
                <button
                  onClick={() => {
                    const target = selectedCluster.cluster_label;
                    closeClusterModal();
                    setDeleteCatTarget(target);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-200 bg-red-50 text-red-700 text-xs font-medium hover:bg-red-100"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
                <button onClick={closeClusterModal} className="p-1.5 rounded-lg hover:bg-slate-200">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              <form onSubmit={handleAddTicketToCluster} className="flex gap-2">
                <input
                  value={addTicketRef}
                  onChange={(e) => setAddTicketRef(e.target.value)}
                  placeholder="Add ticket to this category by Reference ID..."
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
                >
                  + Add Ticket
                </button>
              </form>

              <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl">
                {clusterTickets.map((t) => (
                  <div key={t.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                    <button
                      onClick={() => setPopupRef({ docType: "ticket", sourceId: t.id })}
                      className="text-left min-w-0 flex-1 hover:underline"
                    >
                      <span className="font-mono font-semibold text-blue-700 mr-2">#{t.reference}</span>
                      <span className="text-slate-900 font-medium">{t.summary}</span>
                      {t.category_pending_approval && (
                        <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                          Pending Approval
                        </span>
                      )}
                    </button>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {t.category_pending_approval && (
                        <button
                          onClick={() => handleApproveTicketInCat(t.id)}
                          className="px-2 py-1 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold"
                        >
                          Approve
                        </button>
                      )}
                      <button
                        onClick={() => handleExcludeTicket(t.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 text-red-600 hover:bg-red-50 text-[11px]"
                      >
                        <Trash2 className="w-3 h-3" /> Exclude
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create Category Modal */}
      {showCreateCat && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowCreateCat(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <form
            onSubmit={handleCreateCategory}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md p-6 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Create Category</h3>
              <button type="button" onClick={() => setShowCreateCat(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <input
              required
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="Category name (e.g. Hybris Access / SSO)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateCat(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold"
              >
                Create Category
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create / Edit SOP Modal */}
      {showSopModal && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowSopModal(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <form
            onSubmit={handleSaveSop}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl p-6 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {editingSopId ? "Update SOP" : "Create & Publish SOP"}
              </h3>
              <button type="button" onClick={() => setShowSopModal(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <input
              required
              value={sopTitle}
              onChange={(e) => setSopTitle(e.target.value)}
              placeholder="SOP Title"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={sopCluster}
                onChange={(e) => setSopCluster(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                <option value="">No Category (Individual / General SOP)</option>
                {clusters.map((c, i) => (
                  <option key={`${c.cluster_label}-${i}`} value={c.cluster_label}>
                    {c.cluster_label}
                  </option>
                ))}
              </select>
              <input
                value={sopRefInput}
                onChange={(e) => setSopRefInput(e.target.value)}
                placeholder="Linked Ticket Refs (comma separated)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <RichTextEditor
              value={sopContent}
              onChange={setSopContent}
              placeholder="Write step-by-step SOP instructions, tables, or screenshots..."
              minHeight="200px"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowSopModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
              >
                {editingSopId ? "Update SOP" : "Publish SOP"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Category Warning Modal */}
      {deleteCatTarget && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeleteCatTarget(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="bg-white rounded-2xl border border-red-200 shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-semibold text-slate-900">Delete Category?</h3>
                <p className="text-xs text-slate-600 mt-1">
                  Deleting <strong>{deleteCatTarget}</strong> will unlink all its tickets back to
                  Uncategorized (tickets and SOPs are not deleted).
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setDeleteCatTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                onClick={handleDeleteCategory}
                className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-semibold"
              >
                Delete Category
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete SOP Warning Modal */}
      {deleteSopTarget && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeleteSopTarget(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="bg-white rounded-2xl border border-red-200 shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-semibold text-slate-900">Delete SOP?</h3>
                <p className="text-xs text-slate-600 mt-1">
                  Are you sure you want to permanently delete <strong>{deleteSopTarget.title}</strong>?
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setDeleteSopTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  await api.deleteSop(deleteSopTarget.id);
                  setDeleteSopTarget(null);
                  await loadData();
                }}
                className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-semibold"
              >
                Delete SOP
              </button>
            </div>
          </div>
        </div>
      )}

      {popupRef && (
        <ReferencePopup
          docType={popupRef.docType}
          sourceId={popupRef.sourceId}
          onClose={() => setPopupRef(null)}
        />
      )}

      {sopModalId !== null && (
        <ReferencePopup
          docType="sop"
          sourceId={sopModalId}
          onClose={closeSopInPlace}
        />
      )}
    </div>
  );
}
