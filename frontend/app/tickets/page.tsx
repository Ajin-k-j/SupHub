"use client";

import AllTicketsView from "@/components/AllTicketsView";
import { useAppContext } from "@/context/AppContext";

export default function TicketsPage() {
  const { engineerName } = useAppContext();
  return <AllTicketsView engineerName={engineerName} onChanged={() => {}} />;
}
