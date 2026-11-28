"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { AuthProvider, useAuth } from "@/hooks/use-auth";
import { useTtc } from "./api";
import { AlertBell } from "./alerts";
import "./ttc.css";

// Nav mirrors Figma "Navigation" instance (7:615), limited to screens with a Phase 3 backend.
export const NAV = [
  ["/ttc/dashboard", "Dashboard"], ["/ttc/inbox", "Inbox"], ["/ttc/contacts", "Contacts"], ["/ttc/message-library", "Message Library"], ["/ttc/broadcasts", "Broadcasts"], ["/ttc/ai", "AI Assistant"], ["/ttc/flow-builder", "Flow Builder"], ["/ttc/automation-builder", "Automation Builder"],
  ["/ttc/people", "People"], ["/ttc/pipeline", "Pipeline"], ["/ttc/trials", "Trials"], ["/ttc/bookings", "Bookings"], ["/ttc/payments", "Payments"], ["/ttc/commerce", "Commerce"], ["/ttc/sales", "Ads & Sales"], ["/ttc/action-queue", "Action Queue"], ["/ttc/notifications", "Notifications"], ["/ttc/settings", "Settings"],
] as const;

function Inner({ children }: { children: ReactNode }) {
  const { user, loading, accountRole } = useAuth();
  const router = useRouter();
  const path = usePathname();
  const [open, setOpen] = useState(false); // mobile drawer
  const [collapsed, setCollapsed] = useState(() => typeof window !== "undefined" && localStorage.getItem("ttc:sidebar") === "0"); // desktop
  const toggleMenu = () => {
    if (window.matchMedia("(min-width: 1024px)").matches) setCollapsed((c) => { localStorage.setItem("ttc:sidebar", c ? "1" : "0"); return !c; });
    else setOpen((o) => !o);
  };
  const { data: s } = useTtc<{ timezone?: string }>(user ? "/settings" : null);
  const tz = s?.timezone ?? "Asia/Kolkata";
  useEffect(() => { if (!loading && !user) router.push("/login"); }, [loading, user, router]);
  if (loading || !user) return <div className="ttc grid h-screen place-items-center text-sm">Loading…</div>;
  const here = NAV.find(([h]) => path.startsWith(h))?.[1] ?? "";
  return (
    <div className="ttc flex h-screen overflow-hidden">
      {open && <button type="button" aria-label="Close menu" className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setOpen(false)} />}
      <nav id="ttc-sidebar" aria-label="Workspace" className={`${open ? "flex" : "hidden"} fixed inset-y-0 left-0 z-40 w-[208px] flex-col overflow-y-auto bg-white p-5 lg:static ${collapsed ? "lg:hidden" : "lg:flex"}`}>
        <p className="text-[17px] font-bold">Thanks To Chart</p>
        <p className="mb-6 text-[10px] text-[var(--t-muted)]">CRM 2.0 / WORKSPACE</p>
        <ul className="space-y-1">
          {NAV.map(([href, label], i) => {
            const on = path.startsWith(href);
            return (
              <li key={href}>
                <Link href={href} onClick={() => setOpen(false)} aria-current={on ? "page" : undefined}
                  className={`flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium ${on ? "bg-[var(--t-soft)] text-[var(--t-primary)]" : "text-[var(--t-muted)] hover:bg-[var(--t-field)]"}`}>
                  <span className="text-[10px] opacity-70">{String(i + 1).padStart(2, "0")}</span>{label}
                </Link>
              </li>
            );
          })}
        </ul>
        <p className="mt-auto text-[10px] uppercase text-[var(--t-muted)]">Timezone</p>
        <p className="text-[11px] text-[var(--t-muted)]">{tz}</p>
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-[65px] shrink-0 items-center gap-4 bg-white px-4 text-[13px] sm:px-6">
          <button type="button" className="ttc-btn sm" aria-label="Toggle sidebar" aria-expanded={open || !collapsed} aria-controls="ttc-sidebar" onClick={toggleMenu}>☰</button>
          <span className="text-[var(--t-muted)]">{here}</span>
          <span className="hidden text-[var(--t-muted)] md:inline">Search customers, conversations, orders…</span>
          <span className="ml-auto" /><AlertBell /><span className="font-semibold">TTC workspace</span>
          <span className="hidden text-[11px] text-[var(--t-muted)] sm:inline">{accountRole}</span>
          <Link href="/dashboard" className="text-[11px] text-[var(--t-muted)] underline">Legacy app</Link>
        </header>
        <main className="flex-1 overflow-y-auto p-4 sm:p-8">{children}</main>
      </div>
    </div>
  );
}
export function TtcShell({ children }: { children: ReactNode }) {
  return <AuthProvider><Inner>{children}</Inner></AuthProvider>;
}
