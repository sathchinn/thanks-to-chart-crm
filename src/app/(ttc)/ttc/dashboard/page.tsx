"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useTtc } from "@/components/ttc/api";
import { PipelineBoard } from "@/components/ttc/pipeline-board";
import { Badge, Card, Empty, ErrorBox, PageHead, fmtDate } from "@/components/ttc/ui";

type Item = { id: string; title: string; type: string; status: string; priority: string; due_at: string | null; created_at: string };
const RANGES = { today: ["Today", 1], "7d": ["Last 7 days", 7], "30d": ["Last 30 days", 30] } as const;

type Metrics = Record<"people" | "newInRange" | "pendingTrials" | "activeTrials" | "expiringTrials" | "bookings" | "unreadChats" | "failedMessages" | "accessRemoved" | "duplicates" | "openTasks" | "paidPayments" | "paidSubscribers", number | null>;

function Kpi({ label, v, note, href, loading }: { label: string; v: number | null | undefined; note: string; href: string; loading: boolean }) {
  const text = loading ? "…" : v == null ? "Restricted" : String(v);
  return (
    <Link href={href} className="ttc-card block p-5 transition hover:shadow-md focus-visible:outline focus-visible:outline-2">
      <p className="text-[13px] text-[var(--t-muted)]">{label}</p>
      <p className="my-2 text-[26px] font-bold">{text}</p>
      <p className="text-[11px] text-[var(--t-muted)]">{note}</p>
    </Link>
  );
}

const IST_MS = 5.5 * 36e5;
/** Start of the IST calendar day `daysBack` days ago, as an ISO instant. */
function istStart(nowMs: number, daysBack: number) {
  const d = new Date(nowMs + IST_MS - daysBack * 864e5).toISOString().slice(0, 10);
  return new Date(`${d}T00:00:00+05:30`).toISOString();
}

export default function Dashboard() {
  const [range, setRange] = useState<keyof typeof RANGES>("7d");
  const [now] = useState(() => Date.now());
  // The range ends at the end of today (IST) so "Today" really is today, not today + tomorrow.
  const { from, to } = useMemo(() => ({ from: istStart(now, RANGES[range][1] - 1), to: istStart(now, -1) }), [range, now]);
  const qs = `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const m = useTtc<Metrics>(`/metrics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  const tasks = useTtc<Item[]>("/action-queue?status=open&limit=5");
  const d = m.data, l = m.loading, rl = RANGES[range][0];
  return (
    <>
      <PageHead title="Dashboard">
        {(Object.keys(RANGES) as (keyof typeof RANGES)[]).map((k) => (
          <button key={k} className={`ttc-btn ${range === k ? "primary" : ""}`} aria-pressed={range === k} onClick={() => setRange(k)}>{RANGES[k][0]}</button>
        ))}
      </PageHead>
      <div className="mb-5 rounded-2xl bg-[var(--t-primary)] p-7 text-white">
        <p className="text-[10px] uppercase tracking-wider opacity-80">Your workspace, in focus</p>
        <p className="my-2 text-2xl font-bold">Every conversation. Every next step.</p>
        <p className="text-xs opacity-90">Live database counts (Asia/Kolkata). The date range applies to New, Bookings, Failed Messages and Payments; the rest are current totals.</p>
      </div>
      {m.error && <ErrorBox error={m.error} onRetry={m.reload} />}
      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi loading={l} v={d?.people} label="People" note="Active people" href="/ttc/people" />
        <Kpi loading={l} v={d?.newInRange} label="New" note={rl} href={`/ttc/people${qs}`} />
        <Kpi loading={l} v={d?.activeTrials} label="Active Trials" note="Access confirmed" href="/ttc/trials?status=active" />
        <Kpi loading={l} v={d?.pendingTrials} label="Pending Trials" note="Awaiting review" href="/ttc/trials?status=pending" />
        <Kpi loading={l} v={d?.expiringTrials} label="Expiring Trials" note="Within 3 days" href="/ttc/trials?status=active&expiring=3" />
        <Kpi loading={l} v={d?.bookings} label="Bookings" note={rl} href={`/ttc/bookings${qs}`} />
        <Kpi loading={l} v={d?.paidPayments} label="Payments" note={`Paid · ${rl} · test mode`} href={`/ttc/payments?status=paid&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`} />
        <Kpi loading={l} v={d?.paidSubscribers} label="Paid Subscribers" note="People with a paid payment" href="/ttc/payments?status=paid" />
        <Kpi loading={l} v={d?.unreadChats} label="Unread Chats" note="Conversations awaiting reply" href="/ttc/inbox" />
        <Kpi loading={l} v={d?.failedMessages} label="Failed Messages" note={rl} href="/ttc/inbox" />
        <Kpi loading={l} v={d?.accessRemoved} label="Access Removed" note="Revoked or expired" href="/ttc/trials?status=revoked" />
        <Kpi loading={l} v={d?.duplicates} label="Duplicate Reviews" note="Open" href="/ttc/people" />
        <Kpi loading={l} v={d?.openTasks} label="Pending Tasks" note="Open action items" href="/ttc/action-queue" />
      </div>
      <div className="mb-5"><PipelineBoard embedded /></div>
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card title="Pending actions">
          {tasks.error ? <ErrorBox error={tasks.error} onRetry={tasks.reload} /> : tasks.loading ? <p className="text-sm">Loading…</p> :
            !tasks.data?.length ? <Empty title="No open tasks" hint="Approvals, duplicates and access issues appear here." /> : (
              <ul className="divide-y divide-[var(--t-line)]">
                {tasks.data.map((t) => (
                  <li key={t.id} className="flex items-center gap-3 py-2.5 text-sm">
                    <span className="font-medium">{t.title}</span><Badge status={t.priority} tone={t.priority === "urgent" || t.priority === "high" ? "bad" : "mute"} />
                    <span className="ml-auto text-xs text-[var(--t-muted)]">{fmtDate(t.created_at)}</span>
                  </li>))}
              </ul>)}
        </Card>
        <Card title="Action Queue">
          <p className="mb-3 text-sm text-[var(--t-muted)]">Approvals, duplicates, access steps and payment reconciliation.</p>
          <Link href="/ttc/action-queue" className="ttc-btn primary">Open Action Queue</Link>
        </Card>
      </div>
    </>
  );
}
