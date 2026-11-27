import type { Metadata } from "next";
import { TtcShell } from "@/components/ttc/shell";
export const metadata: Metadata = { title: "TTC CRM", robots: { index: false, follow: false } };
export default function Layout({ children }: { children: React.ReactNode }) { return <TtcShell>{children}</TtcShell>; }
