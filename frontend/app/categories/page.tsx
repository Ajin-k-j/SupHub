"use client";

import { Suspense } from "react";
import CategoriesView from "@/components/CategoriesView";
import { CardGridSkeleton } from "@/components/Skeletons";

export default function CategoriesPage() {
  return (
    <Suspense fallback={<CardGridSkeleton count={4} />}>
      <CategoriesView />
    </Suspense>
  );
}
