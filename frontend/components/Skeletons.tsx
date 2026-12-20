"use client";

export function TableSkeleton({ rows = 6, cols = 6 }: { rows?: number; cols?: number }) {
  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden animate-pulse">
      <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50">
        <div className="h-4 w-40 bg-slate-200 rounded" />
      </div>
      <div className="divide-y divide-slate-200">
        {Array.from({ length: rows }).map((_, r) => (
          <div key={r} className="px-4 py-3.5 flex items-center gap-4">
            {Array.from({ length: cols }).map((__, c) => (
              <div
                key={c}
                className={`h-3.5 bg-slate-200 rounded ${c === 0 ? "w-20" : c === 2 ? "flex-1" : "w-24"}`}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function CardGridSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 animate-pulse">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="h-4 w-48 bg-slate-200 rounded" />
            <div className="h-5 w-20 bg-slate-200 rounded-full" />
          </div>
          <div className="h-3 w-3/4 bg-slate-100 rounded" />
        </div>
      ))}
    </div>
  );
}
