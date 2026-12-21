"use client";

import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import ReferencePopup from "@/components/ReferencePopup";
import { api } from "@/lib/api";
import type { SearchMatch, SearchMode } from "@/lib/types";

const AUTO_SEARCH_ENABLED = process.env.NEXT_PUBLIC_ENABLE_AUTO_SEARCH === "true";

export default function GlobalSearchPage() {
  const [globalQuery, setGlobalQuery] = useState("");
  const [globalMode, setGlobalMode] = useState<SearchMode>("hybrid");
  const [globalResults, setGlobalResults] = useState<SearchMatch[]>([]);
  const [searching, setSearching] = useState(false);
  const [popupRef, setPopupRef] = useState<{
    docType: "ticket" | "sop" | "major_event" | "task";
    sourceId: number;
  } | null>(null);

  useEffect(() => {
    if (!AUTO_SEARCH_ENABLED) return;
    if (!globalQuery.trim()) {
      setGlobalResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        setGlobalResults(await api.globalSearch(globalQuery, globalMode));
      } finally {
        setSearching(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [globalQuery, globalMode]);

  const handleGlobalSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!globalQuery.trim()) return;
    setSearching(true);
    try {
      setGlobalResults(await api.globalSearch(globalQuery, globalMode));
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-blue-600" />
          Global Search (Tickets, Major Events &amp; SOPs)
        </h2>
        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs">
          {(["hybrid", "semantic", "keyword"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setGlobalMode(m)}
              className={`px-3 py-1 rounded-md font-medium capitalize ${
                globalMode === m ? "bg-white text-blue-700 shadow-xs" : "text-slate-600"
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={handleGlobalSearch} className="flex gap-2">
        <input
          value={globalQuery}
          onChange={(e) => setGlobalQuery(e.target.value)}
          placeholder="Search symptoms, error codes, order IDs, Hybris access, return label..."
          className="flex-1 rounded-xl border border-slate-300 px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          type="submit"
          disabled={searching}
          className="px-5 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700"
        >
          {searching ? "Searching..." : "Search"}
        </button>
      </form>

      <div className="space-y-3">
        {globalResults.map((m) => (
          <button
            key={m.chunk_id}
            onClick={() => setPopupRef({ docType: m.doc_type, sourceId: m.source_id })}
            className="w-full text-left p-4 rounded-xl border border-slate-200 bg-slate-50/60 hover:border-blue-400 space-y-1 transition block"
          >
            <span className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-800 text-[10px] font-semibold uppercase">
                  {m.doc_type}
                </span>
                <span className="text-sm font-semibold text-slate-900">
                  {m.source_ref} · {m.title}
                </span>
              </span>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                  m.match_type === "hybrid"
                    ? "bg-indigo-50 text-indigo-700 border-indigo-200"
                    : m.match_type === "semantic"
                      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                      : "bg-amber-50 text-amber-700 border-amber-200"
                }`}
              >
                {m.match_type} ·{" "}
                {m.match_type === "keyword"
                  ? m.bm25_score.toFixed(2)
                  : `${(m.dense_score * 100).toFixed(0)}%`}
              </span>
            </span>
            <span className="block text-xs text-slate-600">{m.snippet}</span>
          </button>
        ))}
      </div>

      {popupRef && (
        <ReferencePopup
          docType={popupRef.docType}
          sourceId={popupRef.sourceId}
          onClose={() => setPopupRef(null)}
        />
      )}
    </div>
  );
}
