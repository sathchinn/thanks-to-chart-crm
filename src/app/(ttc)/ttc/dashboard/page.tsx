"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useTtc } from "@/components/ttc/api";
import { Badge, Card, Empty, ErrorBox, PageHead, fmtDate } from "@/components/ttc/ui";

type Item = { id: string; title: string; type: string; status: string; priority: string; due_at: string | null; created_at: string };
const RANGES = { today: ["Today", 1], "7d": ["Last 7 days", 7], "30d": ["Last 30 days", 30] } as const;

function Kpi({ label, q, note }: { label: string; q: { page?: { total: number }; loading: boolean; error?: { status: number } }; note: string }) {
  const v = q.error ? (q.error.status === 403 ? "Restricted" : "Error") : q.loading ? "…" : String(q.page?.total ?? 0);
  return (
    <div className="ttc-card p-5">
      <p className="text-[13px] text-[var(--t-muted)]">{label}</p>
      <p className="my-2 text-[26px] font-bold">{v}</p>
      <p className="text-[11px] text-[var(--t-muted)]">{note}</p>
    </div>
  );
}
function NotTracked({ label, why }: { label: string; why: string }) {
  return (
    <div className="ttc-card p-5">
      <p className="text-[13px] text-[var(--t-muted)]">{label}</p>
      <p className="my-2 text-[18px] font-semibold text-[var(--t-muted)]">Not tracked yet</p>
      <p className="text-[11px] text-[var(--t-muted)]">{why}</p>
    </div>
  );
}

export default function Dashboard() {
  const [range, setRange] = useState<keyof typeof RANGES>("7d");
  const [now] = useState(() => Date.now());
  const { from, to } = useMemo(() => {
    return { from: new Date(now - (RANGES[range][1] - 1) * 864e5).toISOString().slice(0, 10) + "T00:00:00.000Z", to: new Date(now + 864e5).toISOString() };
  }, [range, now]);
  const people = useTtc("/people?limit=1");
  const tasks = useTtc<Item[]>("/action-queue?status=open&limit=5");
  const pend = useTtc("/trials?status=pending&limit=1");
  const active = useTtc("/trials?status=active&limit=1");
  const bookings = useTtc(`/bookings?from=${from}&to=${to}&limit=1`);
  const dupes = useTtc("/duplicates?limit=1");
  const paid = useTtc("/payments?status=paid&limit=1");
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
        <p className="text-xs opacity-90">Live counts from your TTC data. Date range applies to bookings only; other counts are all-time.</p>
      </div>
      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi label="Pending Tasks" q={tasks} note="Open action items" />
        <Kpi label="People" q={people} note="Active people" />
        <Kpi label="Pending Trials" q={pend} note="Awaiting review" />
        <Kpi label="Active Trials" q={active} note="Access confirmed" />
        <Kpi label="Bookings" q={bookings} note={RANGES[range][0]} />
        <Kpi label="Duplicate Reviews" q={dupes} note="Open" />
        <Kpi label="Paid Payments" q={paid} note="Test mode · admin only" />
        <NotTracked label="Unread Chats" why="No TTC API; see Inbox" />
        <NotTracked label="Failed Messages" why="No TTC API yet" />
        <NotTracked label="Expiring Trials" why="No expiry-window API yet" />
      </div>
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
        <Card title="Pending Tasks">
          <p className="mb-3 text-sm text-[var(--t-muted)]">Action Queue UI is not part of this build; items are listed at left.</p>
          <Link href="/ttc/trials" className="ttc-btn primary">Review trials</Link>
        </Card>
      </div>
    </>
  );
}
