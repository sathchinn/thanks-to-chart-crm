"use client";
import { useState } from "react";
import { ttcFetch, useAction, useTtc } from "@/components/ttc/api";
import { Badge, Card, Empty, ErrorBox, PageHead, Skeleton, Table, Toast, Unavailable, fmtMoney } from "@/components/ttc/ui";
import { useAuth } from "@/hooks/use-auth";

type Product = { id: string; sku: string; name: string; kind: string; amount_minor: number; tax_minor: number; currency: string; duration_days: number | null; active: boolean };
type Person = { id: string; display_name: string | null };
const KINDS = ["subscription", "trial", "training", "other"];

function NewProduct({ onDone }: { onDone: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ sku: "", name: "", kind: "subscription", price: "", currency: "INR", days: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const minor = Math.round(Number(f.price) * 100);
  return (
    <form className="grid gap-2 sm:grid-cols-3" onSubmit={async (e) => { e.preventDefault();
      if (await a.run(() => ttcFetch("/products", { method: "POST", body: { sku: f.sku, name: f.name, kind: f.kind, amount_minor: minor, currency: f.currency, duration_days: f.days ? Number(f.days) : undefined } }), "Product created")) { setF({ ...f, sku: "", name: "", price: "", days: "" }); onDone(); } }}>
      <input aria-label="SKU" className="ttc-input" placeholder="SKU (e.g. TTC-CRUDE-1M)" required maxLength={40} value={f.sku} onChange={set("sku")} />
      <input aria-label="Name" className="ttc-input" placeholder="Product name" required maxLength={120} value={f.name} onChange={set("name")} />
      <select aria-label="Kind" className="ttc-input" value={f.kind} onChange={set("kind")}>{KINDS.map((k) => <option key={k}>{k}</option>)}</select>
      <input aria-label="Price" type="number" min="0.01" step="0.01" className="ttc-input" placeholder="Price (major units)" required value={f.price} onChange={set("price")} />
      <input aria-label="Currency" className="ttc-input" placeholder="Currency (INR, USD…)" required maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} />
      <input aria-label="Duration days" type="number" min="1" className="ttc-input" placeholder="Duration (days, optional)" value={f.days} onChange={set("days")} />
      <div className="sm:col-span-3"><button className="ttc-btn primary" disabled={a.busy || !(minor > 0) || f.currency.length !== 3}>Add product</button><Toast msg={a.msg} /></div>
    </form>
  );
}

function PaymentLink({ products }: { products: Product[] }) {
  const [q, setQ] = useState(""); const [pid, setPid] = useState<string | null>(null); const [prod, setProd] = useState(""); const a = useAction();
  const [out, setOut] = useState<string | null>(null);
  const res = useTtc<Person[]>(!pid && q.trim().length >= 2 ? `/people?limit=5&q=${encodeURIComponent(q.trim())}` : null);
  return (
    <form className="space-y-3 text-sm" onSubmit={async (e) => { e.preventDefault(); setOut(null);
      let link: string | null = null;
      if (await a.run(async () => { const r = await ttcFetch<{ link?: string | null; note?: string }>("/payments", { method: "POST", body: { person_id: pid, product_id: prod } }); link = r.data.link ?? null; setOut(r.data.note ?? null); }, "Payment record created (test mode)")) setOut(link ?? "No link: payments are disabled or test keys are not configured. The record was still created.") }}>
      <input aria-label="Find person" className="ttc-input" placeholder="Find person" value={q} onChange={(e) => { setQ(e.target.value); setPid(null); }} />
      {res.data?.map((p) => <button type="button" key={p.id} className="ttc-btn sm mr-2" onClick={() => { setPid(p.id); setQ(p.display_name ?? "Selected"); }}>{p.display_name ?? "Unnamed"}</button>)}
      <select aria-label="Product" className="ttc-input" value={prod} onChange={(e) => setProd(e.target.value)}><option value="">Select product…</option>{products.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name} — {fmtMoney(p.amount_minor, p.currency)}</option>)}</select>
      <p className="text-xs text-[var(--t-muted)]">Provider is chosen by currency: INR → Razorpay, other → Stripe. Sandbox/test mode only; status changes only via verified provider webhooks.</p>
      <button className="ttc-btn primary" disabled={a.busy || !pid || !prod}>Create test payment link</button>
      <Toast msg={a.msg} />{out && <p className="break-all text-xs">{out}</p>}
    </form>
  );
}

export default function Commerce() {
  const { accountRole } = useAuth(); const admin = accountRole === "admin" || accountRole === "owner";
  const q = useTtc<Product[]>("/products?limit=100"); const a = useAction();
  return (
    <>
      <PageHead title="Commerce" sub="Product catalogue · test mode" />
      {q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : q.loading && !q.data ? <Skeleton /> : (
        <div className="space-y-5">
          <Card title="Products">
            {!q.data?.length ? <Empty title="No products yet" hint="Add products to create payment links with the right currency and price." /> : (
              <Table head={["SKU", "Name", "Kind", "Price", "Duration", "Status", ""]}>
                {q.data.map((p) => (
                  <tr key={p.id}><td className="ttc-td font-medium">{p.sku}</td><td className="ttc-td">{p.name}</td><td className="ttc-td">{p.kind}</td><td className="ttc-td">{fmtMoney(p.amount_minor, p.currency)}</td>
                    <td className="ttc-td">{p.duration_days ? `${p.duration_days}d` : "—"}</td><td className="ttc-td"><Badge status={p.active ? "active" : "inactive"} /></td>
                    <td className="ttc-td">{admin && <button className="ttc-btn sm" disabled={a.busy} onClick={async () => { if (await a.run(() => ttcFetch(`/products?id=${p.id}`, { method: "PATCH", body: { active: !p.active } }), "Updated")) q.reload(); }}>{p.active ? "Deactivate" : "Activate"}</button>}</td></tr>))}
              </Table>)}
            <Toast msg={a.msg} />
          </Card>
          {admin ? <><Card title="Add product"><NewProduct onDone={q.reload} /></Card><Card title="Create payment link"><PaymentLink products={q.data ?? []} /></Card></> : <Unavailable what="Catalogue editing and payment links" why="Admin role required." />}
        </div>)}
    </>
  );
}
