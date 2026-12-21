"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { AiEntityContext, ShiftSession } from "@/lib/types";

interface AppContextValue {
  shift: ShiftSession | null;
  engineerName: string;
  setEngineerName: (name: string) => void;
  refreshShift: () => Promise<void>;
  switchShift: (code: "S1" | "S2" | "S3") => Promise<ShiftSession>;
  activeAiContext: AiEntityContext | null;
  setActiveAiContext: (ctx: AiEntityContext | null) => void;
  supAiOpen: boolean;
  setSupAiOpen: (open: boolean) => void;
  supAiFullscreen: boolean;
  setSupAiFullscreen: (fs: boolean) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [shift, setShift] = useState<ShiftSession | null>(null);
  const [engineerName, setEngineerNameState] = useState("Ajin");
  const [activeAiContext, setActiveAiContext] = useState<AiEntityContext | null>(null);
  const [supAiOpen, setSupAiOpen] = useState(false);
  const [supAiFullscreen, setSupAiFullscreen] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("suphub_engineer_name");
      if (saved) setEngineerNameState(saved);
    } catch {
      // ignore storage errors
    }
    api.getActiveShift().then(setShift).catch(() => {});
    const onAuth = () => {
      api.getActiveShift().then(setShift).catch(() => {});
    };
    window.addEventListener("suphub:authenticated", onAuth);
    return () => window.removeEventListener("suphub:authenticated", onAuth);
  }, []);

  const setEngineerName = useCallback((name: string) => {
    setEngineerNameState(name);
    try {
      localStorage.setItem("suphub_engineer_name", name);
    } catch {
      // ignore
    }
  }, []);

  const refreshShift = useCallback(async () => {
    const active = await api.getActiveShift();
    setShift(active);
  }, []);

  const switchShift = useCallback(
    async (code: "S1" | "S2" | "S3") => {
      const updated = await api.startShift({ shift_code: code, engineer_name: engineerName });
      setShift(updated);
      return updated;
    },
    [engineerName]
  );

  return (
    <AppContext.Provider
      value={{
        shift,
        engineerName,
        setEngineerName,
        refreshShift,
        switchShift,
        activeAiContext,
        setActiveAiContext,
        supAiOpen,
        setSupAiOpen,
        supAiFullscreen,
        setSupAiFullscreen,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useAppContext() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useAppContext must be used inside AppProvider");
  return ctx;
}
