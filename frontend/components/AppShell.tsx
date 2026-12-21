"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Calendar,
  ClipboardList,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  Ticket as TicketIcon,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { useAppContext } from "@/context/AppContext";
import SupAiSidebar from "./SupAiSidebar";

const NAV_ITEMS = [
  { href: "/", label: "Home", icon: LayoutDashboard },
  { href: "/tickets", label: "Tickets", icon: TicketIcon },
  { href: "/handover", label: "Handover", icon: ClipboardList },
  { href: "/events", label: "Events & Calendar", icon: Calendar },
  { href: "/categories", label: "Categories & SOPs", icon: Layers },
  { href: "/knowledge", label: "Knowledge Import", icon: BookOpen },
  { href: "/search", label: "Global Search", icon: Sparkles },
  { href: "/metrics", label: "Cost & Telemetry", icon: BarChart3 },
];

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { shift, engineerName, setEngineerName, switchShift, supAiOpen, setSupAiOpen } = useAppContext();
  const [pendingShiftCode, setPendingShiftCode] = useState<"S1" | "S2" | "S3" | null>(null);
  const [switching, setSwitching] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const handleSignOut = async () => {
    try {
      await api.demoLogout();
    } catch {
      // ignore
    }
    window.dispatchEvent(new CustomEvent("suphub:logged-out"));
  };

  return (
    <div className="h-screen overflow-hidden flex bg-slate-50 text-slate-900">
      {/* Mobile Backdrop */}
      {mobileNavOpen && (
        <div
          onClick={() => setMobileNavOpen(false)}
          className="fixed inset-0 z-40 bg-slate-900/40 md:hidden"
        />
      )}

      {/* Fixed Left Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 h-screen bg-white border-r border-slate-200 flex flex-col shrink-0 transform transition-all md:static md:translate-x-0 ${
          sidebarCollapsed ? "w-16" : "w-60"
        } ${mobileNavOpen ? "translate-x-0" : "-translate-x-full"}`}
      >
        <div className="px-3.5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
          <Link href="/" onClick={() => setMobileNavOpen(false)} className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center font-bold text-sm shrink-0">
              SH
            </div>
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <h1 className="font-bold text-slate-900 leading-tight truncate">SupHub</h1>
                <p className="text-[11px] text-slate-500 truncate">Ops &amp; Handover</p>
              </div>
            )}
          </Link>
          <button
            type="button"
            aria-label={sidebarCollapsed ? "Expand sidebar" : "Minimize sidebar"}
            title={sidebarCollapsed ? "Expand sidebar" : "Minimize sidebar"}
            onClick={() => setSidebarCollapsed((v) => !v)}
            className="hidden md:inline-flex p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 shrink-0"
          >
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileNavOpen(false)}
            className="md:hidden p-1 text-slate-500 hover:text-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="p-2.5 space-y-1 flex-1 text-sm overflow-y-auto">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const isActive =
              href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                title={sidebarCollapsed ? label : undefined}
                onClick={() => setMobileNavOpen(false)}
                className={`w-full flex items-center ${sidebarCollapsed ? "justify-center px-2" : "gap-2.5 px-3"} py-2 rounded-xl font-medium transition ${
                  isActive
                    ? "bg-blue-50 text-blue-700"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {!sidebarCollapsed && <span className="truncate">{label}</span>}
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-200 space-y-2.5 shrink-0">
          {!sidebarCollapsed && (
            <div className="space-y-1">
              <label htmlFor="active-engineer-input" className="block text-[11px] font-semibold text-slate-500 uppercase">
                Active Engineer
              </label>
              <input
                id="active-engineer-input"
                value={engineerName}
                onChange={(e) => setEngineerName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs bg-slate-50"
              />
            </div>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            title={sidebarCollapsed ? "Lock / Sign Out" : undefined}
            className={`w-full flex items-center justify-center ${sidebarCollapsed ? "px-2" : "gap-1.5 px-3"} py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition`}
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            {!sidebarCollapsed && <span>Lock / Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label="Open navigation"
              onClick={() => setMobileNavOpen(true)}
              className="md:hidden p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
            >
              <Menu className="w-4 h-4" />
            </button>
            <span className="text-xs font-semibold text-slate-500 uppercase">Active Shift:</span>
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
              {(["S1", "S2", "S3"] as const).map((code) => (
                <button
                  key={code}
                  onClick={() => {
                    if (shift?.shift_code !== code) {
                      setPendingShiftCode(code);
                    }
                  }}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition ${
                    shift?.shift_code === code
                      ? "bg-white text-blue-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {code}
                </button>
              ))}
            </div>
            {shift && (
              <span className="text-xs text-slate-500 hidden sm:inline">
                {shift.shift_date} · {shift.engineer_name}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/search"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
            >
              <Sparkles className="w-3.5 h-3.5 text-blue-600" /> Global Search
            </Link>
            <button
              type="button"
              onClick={() => setSupAiOpen(!supAiOpen)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                supAiOpen
                  ? "bg-blue-700 text-white shadow-xs"
                  : "bg-gradient-to-r from-blue-600 to-indigo-600 text-white hover:opacity-95 shadow-xs"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" /> Sup AI
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 overflow-y-auto">{children}</main>
      </div>

      <SupAiSidebar
        open={supAiOpen}
        onClose={() => setSupAiOpen(false)}
      />

      {pendingShiftCode && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setPendingShiftCode(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-full bg-blue-50 text-blue-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Switch Shift to {pendingShiftCode}?
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Switching from <strong>{shift?.shift_code}</strong> to{" "}
                  <strong>{pendingShiftCode}</strong> will clear the current Home ticket view
                  (all tickets, logs, and handovers stay safely preserved in the database) so{" "}
                  {pendingShiftCode} can import the latest IFS export.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingShiftCode(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={switching}
                onClick={async () => {
                  setSwitching(true);
                  try {
                    await switchShift(pendingShiftCode);
                    setPendingShiftCode(null);
                  } finally {
                    setSwitching(false);
                  }
                }}
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                {switching ? "Switching..." : `Switch to ${pendingShiftCode}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
