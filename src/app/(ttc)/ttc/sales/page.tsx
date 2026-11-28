"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useTtc } from "@/components/ttc/api";
import { Card, Empty, ErrorBox, PageHead, Skeleton, Table, fmtMoney } from "@/components/ttc/ui";

type S = { funnel: { stage: string; key: string; count: number }[]; bookingsBySource: { source: string; count: number }[]; revenue: Record<string, { paid_minor: number; refunded_minor: number; count: number }> | null; revenueTruncated: boolean };
const RANGES = { "7d": ["Last 7 days", 7], "30d": ["Last 30 days", 30], "90d": ["Last 90 days", 90] } as const;

export default function Sales() {
  const [range, setRange] = useState<keyof typeof RANGES>("30d"); const [now] = useState(() => Date.now());
  const { from, to } = useMemo(() => ({ from: new Date(now - RANGES[range][1] * 864e5).toISOString(), to: new Date(now + 864e5).toISOString() }), [range, now]);
  const q = useTtc<S>(`/sales-summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  const max = Math.max(1, ...(q.data?.funnel.map((f) => f.count) ?? [1]));
  return (
    <>
      <PageHead title="Ads & Sales" sub="From your own data">
        {(Object.keys(RANGES) as (keyof typeof RANGES)[]).map((k) => <button key={k} className={`ttc-btn ${range === k ? "primary" : ""}`} aria-pressed={range === k} onClick={() => setRange(k)}>{RANGES[k][0]}</button>)}
      </PageHead>
      <p className="mb-4 rounded-xl bg-amber-50 p-3 text-xs">No ad platform is connected, so ad spend, impressions and clicks are not shown. Everything below is computed from deals, bookings and verified payments (test mode). Campaign delivery stats are under <Link className="underline" href="/ttc/broadcasts">Broadcasts</Link>.</p>
      {q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : q.loading ? <Skeleton /> : q.data && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Pipeline funnel (deals created in range)">
            {q.data.funnel.length ? <ul className="space-y-2 text-sm">{q.data.funnel.map((f) => <li key={f.key}><div className="flex justify-between"><span>{f.stage}</span><b>{f.count}</b></div><div className="h-2 rounded bg-[var(--t-field)]"><div className="h-2 rounded bg-[var(--t-primary)]" style={{ width: `${(f.count / max) * 100}%` }} /></div></li>)}</ul> : <Empty title="No pipeline yet" hint="Open the Pipeline page to create it." />}
          </Card>
          <Card title="Revenue by currency (verified payments)">
            {q.data.revenue === null ? <p className="text-sm text-[var(--t-muted)]">Admin role required.</p> : !Object.keys(q.data.revenue).length ? <Empty title="No paid payments in range" /> : (
              <Table head={["Currency", "Payments", "Paid", "Refunded", "Net"]}>
                {Object.entries(q.data.revenue).map(([cur, r]) => <tr key={cur}><td className="ttc-td font-medium">{cur}</td><td className="ttc-td">{r.count}</td><td className="ttc-td">{fmtMoney(r.paid_minor, cur)}</td><td className="ttc-td">{fmtMoney(r.refunded_minor, cur)}</td><td className="ttc-td">{fmtMoney(r.paid_minor - r.refunded_minor, cur)}</td></tr>)}
              </Table>)}
            <p className="mt-2 text-[11px] text-[var(--t-muted)]">Currencies are never converted or mixed.{q.data.revenueTruncated && " Showing the first 50,000 payments."}</p>
          </Card>
          <Card title="Bookings by source">
            <Table head={["Source", "Bookings"]}>{q.data.bookingsBySource.map((s) => <tr key={s.source}><td className="ttc-td capitalize">{s.source}</td><td className="ttc-td">{s.count}</td></tr>)}</Table>
          </Card>
        </div>)}
    </>
  );
}
