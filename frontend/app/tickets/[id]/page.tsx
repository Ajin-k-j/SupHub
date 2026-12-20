"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import AiCopilotPanel from "@/components/AiCopilotPanel";
import { TableSkeleton } from "@/components/Skeletons";
import TicketDrawer from "@/components/TicketDrawer";
import { useAppContext } from "@/context/AppContext";
import { api } from "@/lib/api";

function TicketDetailInner() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { engineerName } = useAppContext();
  const rawRef = decodeURIComponent(params.id || "");
  const backHref = searchParams.get("from") === "home" ? "/" : "/tickets";
  const backLabel = backHref === "/" ? "Back to Home" : "Back to All Tickets";

  const [resolvedId, setResolvedId] = useState<number | null>(null);
  const [resolvedRef, setResolvedRef] = useState<string>(rawRef);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function resolveTicket() {
      if (!rawRef) {
        if (active) setError("Invalid ticket reference");
        return;
      }
      try {
        const t = await api.getTicketByRef(rawRef);
        if (active) {
          setResolvedId(t.id);
          setResolvedRef(t.reference);
        }
      } catch {
        const num = Number(rawRef);
        if (Number.isFinite(num)) {
          try {
            const t = await api.getTicket(num);
            if (active) {
              setResolvedId(t.id);
              setResolvedRef(t.reference);
            }
            return;
          } catch {
            // fall through
          }
        }
        if (active) setError(`Ticket "${rawRef}" not found`);
      }
    }
    void resolveTicket();
    return () => {
      active = false;
    };
  }, [rawRef]);

  if (error) {
    return (
      <div className="p-6 bg-white rounded-2xl border border-slate-200 text-sm text-red-600 space-y-2">
        <p>{error}</p>
        <Link href={backHref} className="text-blue-600 hover:underline text-xs font-semibold">
          ← {backLabel}
        </Link>
      </div>
    );
  }

  if (resolvedId === null) {
    return <TableSkeleton rows={4} cols={4} />;
  }

  return (
    <div className="space-y-4">
      <Link
        href={backHref}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:underline"
      >
        <ArrowLeft className="w-3.5 h-3.5" /> {backLabel}
      </Link>
      <AiCopilotPanel
        ticketId={resolvedId}
        ticketReference={resolvedRef}
        engineerName={engineerName}
        onApplied={() => setRefreshNonce((n) => n + 1)}
      />
      <TicketDrawer
        key={refreshNonce}
        ticketId={resolvedId}
        engineerName={engineerName}
        onClose={() => router.push(backHref)}
        onUpdated={() => {}}
      />
    </div>
  );
}

export default function TicketDetailPage() {
  return (
    <Suspense fallback={<TableSkeleton rows={4} cols={4} />}>
      <TicketDetailInner />
    </Suspense>
  );
}
