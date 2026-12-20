"use client";

import { useCallback, useEffect, useState } from "react";
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck } from "lucide-react";
import { api, ApiError } from "@/lib/api";

export default function DemoAuthGate({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<"checking" | "locked" | "unlocked">("checking");
  const [accessCode, setAccessCode] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const checkSession = useCallback(async () => {
    try {
      const me = await api.authMe();
      setStatus(me.authenticated ? "unlocked" : "locked");
    } catch {
      setStatus("locked");
    }
  }, []);

  useEffect(() => {
    checkSession();
    const onUnauthorized = () => {
      setStatus("locked");
      setError("Session expired or unauthorized. Please enter your Demo Access Key.");
    };
    const onLoggedOut = () => {
      setStatus("locked");
      setAccessCode("");
      setError(null);
    };
    window.addEventListener("suphub:unauthorized", onUnauthorized);
    window.addEventListener("suphub:logged-out", onLoggedOut);
    return () => {
      window.removeEventListener("suphub:unauthorized", onUnauthorized);
      window.removeEventListener("suphub:logged-out", onLoggedOut);
    };
  }, [checkSession]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessCode.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.demoLogin(accessCode.trim());
      setAccessCode("");
      setStatus("unlocked");
      window.dispatchEvent(new CustomEvent("suphub:authenticated"));
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError(err.message || "Too many attempts. Please wait a minute before trying again.");
      } else if (err instanceof ApiError && err.status === 401) {
        setError("Invalid Demo Access Key. Please check your key and try again.");
      } else {
        setError(err instanceof Error ? err.message : "Unable to verify access key.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (status === "checking") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-600 text-sm">
        <div className="flex items-center gap-2.5 bg-white px-5 py-3.5 rounded-xl border border-slate-200 shadow-xs">
          <ShieldCheck className="w-4 h-4 text-blue-600 animate-pulse" />
          <span>Verifying SupHub session...</span>
        </div>
      </div>
    );
  }

  if (status === "locked") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100 p-4">
        <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-7 space-y-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold">
              SH
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900">SupHub Access Gate</h1>
              <p className="text-xs text-slate-500">
                Production Support Ops, Hybrid RAG &amp; AI Ticket Copilot
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-xs text-slate-600 flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
            <span>
              This demo workspace is protected. Enter the Demo Access Key to unlock an{" "}
              <strong>HttpOnly</strong> signed session cookie.
            </span>
          </div>

          <form onSubmit={handleUnlock} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="demo-access-key" className="block text-xs font-semibold text-slate-700">
                Demo Access Key
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="demo-access-key"
                  type={showCode ? "text" : "password"}
                  autoComplete="current-password"
                  value={accessCode}
                  onChange={(e) => setAccessCode(e.target.value)}
                  placeholder="Enter access key..."
                  className="w-full rounded-xl border border-slate-300 pl-9 pr-10 py-2.5 text-sm text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowCode((v) => !v)}
                  aria-label={showCode ? "Hide access key" : "Show access key"}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600"
                >
                  {showCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !accessCode.trim()}
              className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 transition"
            >
              {submitting ? "Unlocking..." : "Unlock Workspace"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
