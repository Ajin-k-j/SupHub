import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Suspense } from "react";
import AppShell from "@/components/AppShell";
import DemoAuthGate from "@/components/DemoAuthGate";
import { AppProvider } from "@/context/AppContext";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "SupHub — Support Operations & Handover",
  description: "Production Support Shift Handover, Hybrid Search & Knowledge Studio",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col" suppressHydrationWarning>
        <DemoAuthGate>
          <AppProvider>
            <AppShell>
              <Suspense fallback={<div className="p-6 text-xs text-slate-500">Loading...</div>}>
                {children}
              </Suspense>
            </AppShell>
          </AppProvider>
        </DemoAuthGate>
      </body>
    </html>
  );
}
