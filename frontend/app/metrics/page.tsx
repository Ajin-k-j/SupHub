"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, DollarSign, RefreshCw, ShieldCheck, Trash2, Zap } from "lucide-react";
import { api } from "@/lib/api";
import type {
  CacheStatsResponse,
  CostMetricsResponse,
  GuardrailsStatsResponse,
  ModelPricingItem,
} from "@/lib/types";

export default function MetricsPage() {
  const [cost, setCost] = useState<CostMetricsResponse | null>(null);
  const [pricing, setPricing] = useState<ModelPricingItem[]>([]);
  const [cache, setCache] = useState<CacheStatsResponse | null>(null);
  const [guardrails, setGuardrails] = useState<GuardrailsStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingModel, setSavingModel] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [c, p, ca, g] = await Promise.all([
        api.getCostMetrics(),
        api.listPricing(),
        api.getCacheStats(),
        api.getGuardrailsStats(),
      ]);
      setCost(c);
      setPricing(p);
      setCache(ca);
      setGuardrails(g);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load metrics");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadAll();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadAll]);

  const handleToggleFreeTier = async (item: ModelPricingItem) => {
    setSavingModel(item.model_id);
    setError(null);
    try {
      const nextFree = !item.is_free_tier;
      await api.updatePricing(item.model_id, {
        is_free_tier: nextFree,
        actual_input_per_1m_usd: nextFree ? 0 : item.reference_input_per_1m_usd,
        actual_cached_input_per_1m_usd: nextFree ? 0 : item.reference_cached_input_per_1m_usd,
        actual_output_per_1m_usd: nextFree ? 0 : item.reference_output_per_1m_usd,
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update pricing");
    } finally {
      setSavingModel(null);
    }
  };

  if (loading) {
    return (
      <div className="p-6 bg-white rounded-2xl border border-slate-200 text-xs text-slate-500">
        Loading Cost &amp; Telemetry Dashboard...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Cost &amp; Telemetry Dashboard</h1>
          <p className="text-xs text-slate-500">
            Live LLM + Embedding usage, Actual vs Shadow USD cost, cache hit rate, guardrails, and daily caps.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void loadAll();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
          <button
            type="button"
            onClick={async () => {
              await api.clearCache();
              await loadAll();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-amber-200 bg-amber-50 text-xs font-semibold text-amber-800 hover:bg-amber-100"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear AI Cache
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      {cost && (
        <>
          {/* KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
                <span>TOTAL COST (ACTUAL / SHADOW)</span>
                <DollarSign className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="text-lg font-bold text-slate-900">
                ${cost.totals.actual_cost_usd.toFixed(5)}{" "}
                <span className="text-xs font-normal text-slate-500">
                  / ${cost.totals.shadow_cost_usd.toFixed(5)}
                </span>
              </div>
              <p className="text-[11px] text-slate-500">
                LLM: ${cost.llm.shadow_cost_usd.toFixed(5)} · Embed: ${cost.embedding.shadow_cost_usd.toFixed(5)}
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
                <span>TOKENS (LLM / EMBED)</span>
                <Zap className="w-4 h-4 text-blue-600" />
              </div>
              <div className="text-lg font-bold text-slate-900">
                {cost.llm.total_tokens.toLocaleString()}{" "}
                <span className="text-xs font-normal text-slate-500">
                  / {cost.embedding.total_tokens.toLocaleString()}
                </span>
              </div>
              <p className="text-[11px] text-slate-500">
                Embed split: {cost.embedding.query_tokens.toLocaleString()} query ·{" "}
                {cost.embedding.ingestion_tokens.toLocaleString()} ingest
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
                <span>CACHE HIT RATE</span>
                <Activity className="w-4 h-4 text-purple-600" />
              </div>
              <div className="text-lg font-bold text-slate-900">
                {(cost.cache_hit_rate * 100).toFixed(1)}%
              </div>
              <p className="text-[11px] text-slate-500">
                {cache?.active_entries ?? 0} active entries · {cache?.total_cache_hits ?? 0} hits · p50{" "}
                {cost.latency_ms.p50}ms / p95 {cost.latency_ms.p95}ms
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
                <span>DAILY CAPS &amp; GUARDRAILS</span>
                <ShieldCheck className="w-4 h-4 text-amber-600" />
              </div>
              <div className="text-lg font-bold text-slate-900">
                {cost.daily_caps.llm_calls_used} / {cost.daily_caps.llm_calls_cap} LLM
              </div>
              <p className="text-[11px] text-slate-500">
                Embed: {cost.daily_caps.embed_tokens_used.toLocaleString()} /{" "}
                {cost.daily_caps.embed_tokens_cap.toLocaleString()} · Blocked:{" "}
                {guardrails?.persisted_blocked_requests ?? 0}
              </p>
            </div>
          </div>

          {/* 1,000-Request Projections & Guardrails */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
              <h2 className="text-sm font-bold text-slate-900">
                Projected Cost per 1,000 AI Requests
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-slate-500">
                      <th className="py-2 pr-3">Scenario</th>
                      <th className="py-2 pr-3">Actual USD</th>
                      <th className="py-2">Shadow USD</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="py-2 pr-3 font-medium text-slate-800">0% Cache (Baseline)</td>
                      <td className="py-2 pr-3">${cost.projected_per_1k_requests.baseline_0_cache.actual_usd.toFixed(4)}</td>
                      <td className="py-2">${cost.projected_per_1k_requests.baseline_0_cache.shadow_usd.toFixed(4)}</td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-3 font-medium text-blue-700">
                        Observed Blended ({(cost.cache_hit_rate * 100).toFixed(1)}% hit)
                      </td>
                      <td className="py-2 pr-3 font-semibold">${cost.projected_per_1k_requests.observed_blended.actual_usd.toFixed(4)}</td>
                      <td className="py-2 font-semibold">${cost.projected_per_1k_requests.observed_blended.shadow_usd.toFixed(4)}</td>
                    </tr>
                    {Object.entries(cost.projected_per_1k_requests.scenarios).map(([pct, val]) => (
                      <tr key={pct}>
                        <td className="py-2 pr-3 text-slate-600">{pct} Cache Hit Rate</td>
                        <td className="py-2 pr-3">${val.actual_usd.toFixed(4)}</td>
                        <td className="py-2">${val.shadow_usd.toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
              <h2 className="text-sm font-bold text-slate-900">
                Guardrails &amp; Traffic Summary
              </h2>
              {Object.values(guardrails?.runtime_counters || {}).some((v) => v > 0) ? (
                <div className="grid grid-cols-2 gap-2 text-xs">
                  {Object.entries(guardrails?.runtime_counters || {})
                    .filter(([, v]) => v > 0)
                    .map(([k, v]) => (
                      <div key={k} className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 flex items-center justify-between">
                        <span className="text-slate-600 truncate pr-2">{k.replace(/_/g, " ")}</span>
                        <span className="font-bold text-slate-900">{v}</span>
                      </div>
                    ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  No PII redactions, injections, or policy blocks triggered yet in this runtime.
                </p>
              )}
              <div className="pt-2 border-t border-slate-200 text-xs text-slate-600 flex flex-wrap gap-3">
                <span>
                  Multi-turn: <strong>{cost.multiturn_vs_standalone.multiturn.count}</strong> (
                  {cost.multiturn_vs_standalone.multiturn.tokens} tok)
                </span>
                <span>
                  Standalone: <strong>{cost.multiturn_vs_standalone.standalone.count}</strong> (
                  {cost.multiturn_vs_standalone.standalone.tokens} tok)
                </span>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Dynamic Pricing Config Table */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900">Model Pricing Config (Actual vs Reference)</h2>
          <p className="text-xs text-slate-500">
            Toggle Free Tier vs Paid rates dynamically without code changes.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-2 pr-3">Provider</th>
                <th className="py-2 pr-3">Model ID</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Input / Output Tokens</th>
                <th className="py-2 pr-3">Actual In / Out ($/1M)</th>
                <th className="py-2 pr-3">Ref In / Out ($/1M)</th>
                <th className="py-2">Tier Mode</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pricing
                .filter((row) => {
                  const activeLlm = cost?.active_models?.llm_model;
                  const activeEmb = cost?.active_models?.embedding_model;
                  const used = Boolean(cost?.by_model?.[row.model_id]?.calls);
                  return row.model_id === activeLlm || row.model_id === activeEmb || used;
                })
                .map((row) => {
                  const usage = cost?.by_model?.[row.model_id];
                  return (
                    <tr key={row.model_id}>
                      <td className="py-2.5 pr-3 font-medium text-slate-700">{row.provider}</td>
                      <td className="py-2.5 pr-3 font-mono text-slate-900">{row.model_id}</td>
                      <td className="py-2.5 pr-3 uppercase text-slate-500">{row.model_type}</td>
                      <td className="py-2.5 pr-3 font-mono text-slate-700">
                        {(usage?.prompt_tokens ?? 0).toLocaleString()} / {(usage?.completion_tokens ?? 0).toLocaleString()}
                      </td>
                      <td className="py-2.5 pr-3">
                        ${row.actual_input_per_1m_usd.toFixed(3)} / ${row.actual_output_per_1m_usd.toFixed(3)}
                      </td>
                      <td className="py-2.5 pr-3 text-slate-500">
                        ${row.reference_input_per_1m_usd.toFixed(3)} / ${row.reference_output_per_1m_usd.toFixed(3)}
                      </td>
                      <td className="py-2.5">
                        <button
                          type="button"
                          disabled={savingModel === row.model_id}
                          onClick={() => handleToggleFreeTier(row)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition ${
                            row.is_free_tier
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                              : "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100"
                          }`}
                        >
                          {savingModel === row.model_id
                            ? "Saving..."
                            : row.is_free_tier
                            ? "Free Tier ($0)"
                            : "Paid Rate"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
