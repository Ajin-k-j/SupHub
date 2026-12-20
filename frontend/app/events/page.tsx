"use client";

import { Suspense } from "react";
import EventsCalendarView from "@/components/EventsCalendarView";
import { CardGridSkeleton } from "@/components/Skeletons";
import { useAppContext } from "@/context/AppContext";

function EventsInner() {
  const { engineerName } = useAppContext();
  return <EventsCalendarView engineerName={engineerName} onTasksChanged={() => {}} />;
}

export default function EventsPage() {
  return (
    <Suspense fallback={<CardGridSkeleton count={4} />}>
      <EventsInner />
    </Suspense>
  );
}
