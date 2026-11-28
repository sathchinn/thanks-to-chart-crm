"use client";
import { FilterBar, type FieldDef } from "@/components/ttc/filter-bar";
import { useState } from "react";
import { urlRange, useTtc } from "@/components/ttc/api";
import { Badge, Card, Drawer, Empty, ErrorBox, PageHead, Pager, RangeBanner, Skeleton, Table, fmtDate, fmtMoney } from "@/components/ttc/ui";

type Pay = { id: string; provider: string; mode: string; amount_minor: number; tax_minor: number; currency: string; refunded_minor: number; status: string; provider_payment_id: string | null; paid_at: string | null; created_at: string };
type Detail = { payment: Pay; history: { id: string; created_at: string; [k: string]: unknown }[]; refunds: { id: string; amount_minor?: number; status?: string; created_at: string }[] };
const STATUSES = ["", "created", "pending", "paid", "failed", "cancelled", "refunded", "partially_refunded"];
type Recon = { id: string; title: string; created_at: string };

function Detail({ id }: { id: string }) {
  const q = useTtc<Detail>(`/payments/${id}`);
  if (q.loading) return <Skeleton />;
  if (q.error) return <ErrorBox error={q.error} onRetry={q.reload} />;
  const { payment: p, history, refunds } = q.data!;
  return (
    <div className="space-y-4 text-sm">
      <p className="text-xl font-bold">{fmtMoney(p.amount_minor, p.currency)} <Badge status={p.status} /></p>
      <p className="text-xs text-[var(--t-muted)]">{p.provider} · {p.mode} mode · ref {p.provider_payment_id ?? "—"} · tax {fmtMoney(p.tax_minor, p.currency)} · refunded {fmtMoney(p.refunded_minor, p.currency)}</p>
      <p className="text-xs">Paid at: {fmtDate(p.paid_at)}</p>
      <Card title="Refunds">{refunds?.length ? refunds.map((r) => <p key={r.id} className="py-1 text-xs">{fmtDate(r.created_at)} · {r.amount_minor != null ? fmtMoney(r.amount_minor, p.currency) : ""} {r.status}</p>) : <Empty title="No refunds recorded" hint="Refunds are recorded from provider webhooks; none is initiated from this screen." />}</Card>
      <Card title="Audit trail">{history?.length ? <ul className="space-y-1 text-xs">{history.map((h) => <li key={h.id}>{fmtDate(h.created_at)} — {String(h.event ?? h.action ?? "")}</li>)}</ul> : <Empty title="No audit entries" />}</Card>
    </div>
  );
}

const FILTER_FIELDS: FieldDef[] = [
  { key: "status", label: "Status", type: "enum", options: STATUSES.filter(Boolean) },
  { key: "provider", label: "Provider", type: "enum", options: ["razorpay", "stripe"] },
  { key: "currency", label: "Currency", type: "text" },
  { key: "amount", label: "Amount (minor units, e.g. paise)", type: "number" },
  { key: "paid_at", label: "Paid on", type: "date" },
  { key: "created_at", label: "Created on", type: "date" },
];
export default function Payments() {
  const [fq, setFq] = useState(""); const [rng, setRng] = useState(urlRange);
  const [status, setStatus] = useState(() => { const s = typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("status") ?? ""; return STATUSES.includes(s) ? s : ""; }); const [offset, setOffset] = useState(0); const [sel, setSel] = useState<string | null>(null);
  const list = useTtc<Pay[]>(`/payments?limit=25&offset=${offset}${status ? `&status=${status}` : ""}${rng ? `&from=${encodeURIComponent(rng.from)}&to=${encodeURIComponent(rng.to)}` : ""}${fq}`);
  const settings = useTtc<{ payments_enabled?: boolean; payment_mode?: string } | null>("/settings");
  const recon = useTtc<Recon[]>("/action-queue?status=open&type=payment_reconciliation&limit=10");
  return (
    <>
      <PageHead title="Payments">
        <select aria-label="Status" className="ttc-input !w-48" value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}>{STATUSES.map((s) => <option key={s} value={s}>{s ? s.replace("_", " ") : "All statuses"}</option>)}</select>
      </PageHead>
      <div className="mb-4 rounded-xl bg-amber-50 p-3 text-xs">Test mode only: live payments are disabled at the database level. Payment status changes only via verified provider webhooks. Providers: Razorpay, Stripe.
        {settings.data && <b className="ml-2">Payments {settings.data.payments_enabled ? "enabled" : "disabled"} · mode {settings.data.payment_mode ?? "test"}</b>}</div>
      <RangeBanner range={rng} onClear={() => { setRng(null); setOffset(0); window.history.replaceState(null, "", window.location.pathname); }} />
      <FilterBar module="payments" fields={FILTER_FIELDS} onChange={(x) => { setFq(x); setOffset(0); }} />
      {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : list.loading && !list.data ? <Skeleton /> : !list.data?.length ? <Empty title="No payments" /> : (
        <>
          <Table head={["Created", "Provider", "Amount", "Status", "Refunded", "Reference"]}>
            {list.data.map((p) => <tr key={p.id} className="cursor-pointer hover:bg-[var(--t-field)]" onClick={() => setSel(p.id)}><td className="ttc-td"><button className="hover:underline" onClick={() => setSel(p.id)}>{fmtDate(p.created_at)}</button></td><td className="ttc-td capitalize">{p.provider} <span className="text-[10px] text-[var(--t-muted)]">{p.mode}</span></td><td className="ttc-td">{fmtMoney(p.amount_minor, p.currency)}</td><td className="ttc-td"><Badge status={p.status} /></td><td className="ttc-td">{p.refunded_minor ? fmtMoney(p.refunded_minor, p.currency) : "—"}</td><td className="ttc-td text-xs">{p.provider_payment_id ?? "—"}</td></tr>)}
          </Table>
          <Pager page={list.page} onChange={setOffset} />
        </>)}
      <Card title="Reconciliation" className="mt-5">
        {recon.error ? <ErrorBox error={recon.error} onRetry={recon.reload} /> : !recon.data?.length ? <Empty title="Nothing to reconcile" hint="Amount mismatches, duplicate provider ids and over-refunds appear here." /> : <ul className="space-y-1 text-sm">{recon.data.map((r) => <li key={r.id}>{r.title} <span className="text-xs text-[var(--t-muted)]">{fmtDate(r.created_at)}</span></li>)}</ul>}
      </Card>
      <Drawer open={!!sel} onClose={() => setSel(null)} title="Payment">{sel && <Detail id={sel} />}</Drawer>
    </>
  );
}
