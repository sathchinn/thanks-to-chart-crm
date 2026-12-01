"use client";
import { FilterBar, type FieldDef } from "@/components/ttc/filter-bar";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ttcFetch, urlRange, useAction, useTtc, useTz } from "@/components/ttc/api";
import { Badge, Card, Drawer, Empty, ErrorBox, PageHead, Pager, RangeBanner, Skeleton, Table, Toast, fmtDate, fmtMoney } from "@/components/ttc/ui";
import { useAuth } from "@/hooks/use-auth";

type Contact = { id: string; name: string | null; phone: string; email: string | null };
type Booking = {
  id: string; status: string; starts_at: string; ends_at: string; created_at: string; notes: string | null; source: string; journey: string;
  external_ref: string | null; customer_name: string | null; customer_email: string | null; customer_phone: string | null;
  program_title: string | null; training_format: string | null; amount_minor: number | null; mrp_minor: number | null; currency: string;
  payment_status: string; payment_mode: string | null; payment_ref: string | null; wp_status: string | null; expires_at: string | null; wp_synced_at: string | null;
  contact_resolution: string; contact_review_reason: string | null; trial_interest: string | null; trial_interest_at: string | null; contact_id: string | null;
  ttc_booking_type: { key: string; name: string } | null; contacts: Contact | null;
};
const STATUSES = ["pending", "confirmed", "cancelled", "completed", "no_show"];
const PAYMENTS = ["free", "unpaid", "pending", "paid", "failed", "refunded", "venue"];
const SOURCES = ["admin", "wordpress", "whatsapp", "api"];
const JOURNEYS = ["admin", "website", "whatsapp_flow", "whatsapp_buttons", "api"];
const label = (s: string) => s.replace(/_/g, " ");
const who = (b: Booking) => b.customer_name || b.contacts?.name || b.customer_email || b.contacts?.phone || "—";
const amount = (b: Booking) => (b.payment_status === "free" || b.amount_minor === 0 ? "Free" : b.amount_minor != null ? fmtMoney(b.amount_minor, b.currency) : "—");
const SORTS: [string, string][] = [["starts_at", "Session date"], ["created_at", "Created"], ["amount_minor", "Amount"], ["status", "Status"]];
const FILTER_FIELDS: FieldDef[] = [
  { key: "status", label: "Status", type: "enum", options: STATUSES },
  { key: "source", label: "Source", type: "enum", options: SOURCES },
  { key: "payment_status", label: "Payment", type: "enum", options: PAYMENTS },
  { key: "journey", label: "Journey", type: "enum", options: JOURNEYS },
  { key: "starts_at", label: "Starts", type: "date" },
];

function Row({ k, v }: { k: string; v: ReactNode }) {
  return <div className="flex gap-3 py-1 text-xs"><span className="w-32 shrink-0 text-[var(--t-muted)]">{k}</span><span className="min-w-0 break-words">{v ?? "—"}</span></div>;
}

function LinkContact({ bookingId, onDone }: { bookingId: string; onDone: () => void }) {
  const a = useAction();
  return (
    <div className="mt-2 space-y-2">
      <p className="text-[11px] text-[var(--t-muted)]">Open Contacts, find the right person (check the phone number), and paste their contact ID. A wrong link would send messages to the wrong person.</p>
      <ContactIdForm busy={a.busy} onSubmit={(id) => void a.run(() => ttcFetch(`/bookings/${bookingId}`, { method: "POST", body: { action: "link_contact", contact_id: id } }), "Contact linked").then((ok) => ok && onDone())} />
      <Toast msg={a.msg} />
    </div>
  );
}
function ContactIdForm({ onSubmit, busy }: { onSubmit: (id: string) => void; busy: boolean }) {
  const [id, setId] = useState(""); const ok = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id.trim());
  return <div className="flex gap-2"><input aria-label="Contact ID" className="ttc-input" placeholder="Contact ID (UUID)" value={id} onChange={(e) => setId(e.target.value)} /><button className="ttc-btn primary" disabled={!ok || busy} onClick={() => onSubmit(id.trim())}>Link</button></div>;
}

function Detail({ id, tz, canWrite, onChanged }: { id: string; tz: string; canWrite: boolean; onChanged: () => void }) {
  const q = useTtc<{ booking: Booking; history: { id: string; created_at: string; event: string; detail: Record<string, unknown> | null }[] }>(`/bookings/${id}`);
  const a = useAction(); const [confirmCancel, setConfirmCancel] = useState(false); const [linking, setLinking] = useState(false);
  if (q.loading) return <Skeleton />;
  if (q.error) return <ErrorBox error={q.error} onRetry={q.reload} />;
  const b = q.data!.booking; const wp = b.source === "wordpress";
  const act = async (body: Record<string, unknown>, ok: string) => { if (await a.run(() => ttcFetch(`/bookings/${id}`, { method: "POST", body }), ok)) { setConfirmCancel(false); setLinking(false); q.reload(); onChanged(); } };
  return (
    <div className="space-y-4 text-sm">
      <p className="flex flex-wrap items-center gap-2"><b>{b.program_title ?? b.ttc_booking_type?.name ?? "Booking"}</b><Badge status={b.status} /><Badge status={b.payment_status} /></p>
      <Card title="Session">
        <Row k="When" v={`${fmtDate(b.starts_at, tz)} (${tz})`} />
        <Row k="Training format" v={b.training_format ? label(b.training_format) : null} />
        <Row k="Source" v={`${label(b.source)} · ${label(b.journey)}`} />
        <Row k="Created" v={fmtDate(b.created_at, tz)} />
        {b.expires_at && <Row k="Hold expires" v={fmtDate(b.expires_at, tz)} />}
        {b.notes && <Row k="Notes" v={b.notes} />}
      </Card>
      <Card title="Customer">
        <Row k="Name" v={b.customer_name} /><Row k="Email" v={b.customer_email} /><Row k="Phone" v={b.customer_phone} />
        <Row k="CRM contact" v={b.contacts ? <a className="underline" href="/ttc/contacts">{b.contacts.name || b.contacts.phone}</a> : <Badge status="needs review" tone="warn" />} />
        {b.contact_resolution === "needs_review" && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-xs">No safe contact match ({label(b.contact_review_reason ?? "unknown")}). WhatsApp messages are held until a contact is linked.</p>}
        {canWrite && !b.contact_id && <><button className="ttc-btn sm mt-2" onClick={() => setLinking((v) => !v)}>Link contact</button>{linking && <LinkContact bookingId={id} onDone={() => { setLinking(false); q.reload(); onChanged(); }} />}</>}
        {b.trial_interest && <Row k="7-day trial" v={<Badge status={b.trial_interest} tone={b.trial_interest === "interested" ? "good" : "mute"} />} />}
      </Card>
      <Card title="Payment">
        <Row k="Amount" v={amount(b)} />{b.mrp_minor ? <Row k="MRP" v={fmtMoney(b.mrp_minor, b.currency)} /> : null}
        <Row k="Mode" v={b.payment_mode} /><Row k="Reference" v={b.payment_ref} />
      </Card>
      <Card title="WordPress">
        <Row k="WordPress booking" v={b.external_ref ? `#${b.external_ref}` : null} /><Row k="WordPress status" v={b.wp_status} /><Row k="Last synced" v={fmtDate(b.wp_synced_at, tz)} />
      </Card>
      {canWrite ? (
        <Card title="Actions">
          {wp && <p className="mb-2 text-xs text-[var(--t-muted)]">Confirm, cancel and reschedule are done in WordPress; the CRM updates automatically.</p>}
          <div className="flex flex-wrap gap-2">
            {!wp && b.status === "pending" && <button className="ttc-btn primary" disabled={a.busy} onClick={() => act({ action: "confirm" }, "Booking confirmed")}>Confirm</button>}
            {!wp && (b.status === "pending" || b.status === "confirmed") && <button className="ttc-btn danger" disabled={a.busy} onClick={() => setConfirmCancel(true)}>Cancel</button>}
            {b.status === "confirmed" && <><button className="ttc-btn" disabled={a.busy} onClick={() => act({ action: "complete" }, "Marked completed")}>Mark completed</button><button className="ttc-btn" disabled={a.busy} onClick={() => act({ action: "no_show" }, "Marked no-show")}>No-show</button></>}
          </div>
          {confirmCancel && <div role="alertdialog" className="mt-3 rounded-xl bg-rose-50 p-3 text-xs">Cancel this booking?<button className="ttc-btn sm danger ml-2" disabled={a.busy} onClick={() => act({ action: "cancel" }, "Booking cancelled")}>Yes, cancel</button><button className="ttc-btn sm ml-2" onClick={() => setConfirmCancel(false)}>Keep</button></div>}
          <div className="mt-2"><Toast msg={a.msg} /></div>
        </Card>) : <p className="text-xs text-[var(--t-muted)]">Viewers cannot change bookings.</p>}
      <Card title="History">{q.data!.history?.length ? <ul className="space-y-1 text-xs">{q.data!.history.map((h) => <li key={h.id}>{fmtDate(h.created_at, tz)} — {label(h.event)}</li>)}</ul> : <Empty title="No history" />}</Card>
    </div>
  );
}

export default function Bookings() {
  const [fq, setFq] = useState(""); const [rng, setRng] = useState(urlRange);
  const { accountRole } = useAuth(); const canWrite = accountRole === "owner" || accountRole === "admin" || accountRole === "agent";
  const tz = useTz(); const [offset, setOffset] = useState(0); const [sel, setSel] = useState<string | null>(null);
  const [search, setSearch] = useState(""); const [term, setTerm] = useState(""); const [when, setWhen] = useState(""); const [status, setStatus] = useState("");
  const [pay, setPay] = useState(""); const [review, setReview] = useState(false); const [sort, setSort] = useState("starts_at"); const [dir, setDir] = useState("desc");
  useEffect(() => { const t = setTimeout(() => { setTerm(search.trim()); setOffset(0); }, 300); return () => clearTimeout(t); }, [search]);
  const qs = useMemo(() => {
    const p = new URLSearchParams({ limit: "25", offset: String(offset), sort, dir });
    if (term) p.set("q", term); if (when) p.set("when", when); if (status) p.set("status", status); if (pay) p.set("payment_status", pay); if (review) p.set("needs_review", "1");
    if (rng) { p.set("from", rng.from); p.set("to", rng.to); }
    return `${p.toString()}${fq}`;
  }, [offset, sort, dir, term, when, status, pay, review, rng, fq]);
  const list = useTtc<Booking[]>(`/bookings?${qs}`);
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setOffset(0); };
  return (
    <>
      <PageHead title="Bookings" sub={`Website and WhatsApp bookings · times in ${tz}`}>
        <button className="ttc-btn" onClick={() => void list.reload()}>Refresh</button>
      </PageHead>
      <RangeBanner range={rng} onClear={() => { setRng(null); setOffset(0); window.history.replaceState(null, "", window.location.pathname); }} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input aria-label="Search bookings" className="ttc-input !w-64" placeholder="Search name, email, phone, program, WP #" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select aria-label="Timing" className="ttc-input !w-36" value={when} onChange={(e) => reset(setWhen)(e.target.value)}><option value="">All dates</option><option value="upcoming">Upcoming</option><option value="past">Past</option></select>
        <select aria-label="Status" className="ttc-input !w-36" value={status} onChange={(e) => reset(setStatus)(e.target.value)}><option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
        <select aria-label="Payment" className="ttc-input !w-36" value={pay} onChange={(e) => reset(setPay)(e.target.value)}><option value="">All payments</option>{PAYMENTS.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
        <select aria-label="Sort by" className="ttc-input !w-36" value={sort} onChange={(e) => reset(setSort)(e.target.value)}>{SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <button className="ttc-btn sm" aria-label="Toggle sort direction" onClick={() => reset(setDir)(dir === "asc" ? "desc" : "asc")}>{dir === "asc" ? "↑ Oldest first" : "↓ Newest first"}</button>
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={review} onChange={(e) => reset(setReview)(e.target.checked)} />Needs contact review</label>
      </div>
      <FilterBar module="bookings" fields={FILTER_FIELDS} onChange={(x) => { setFq(x); setOffset(0); }} />
      {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : list.loading && !list.data ? <Skeleton /> : !list.data?.length ? <Empty title="No bookings match" hint="Bookings made on the website or through WhatsApp appear here automatically." /> : (
        <>
          <Table head={["Customer", "Program", "Session", "Status", "Payment", "Amount", "Source", "Created"]}>
            {list.data.map((b) => (
              <tr key={b.id} tabIndex={0} className="cursor-pointer hover:bg-[var(--t-field)]" onClick={() => setSel(b.id)} onKeyDown={(e) => e.key === "Enter" && setSel(b.id)}>
                <td className="ttc-td"><span className="font-medium">{who(b)}</span>{b.contact_resolution === "needs_review" && <span className="ml-2"><Badge status="review" tone="warn" /></span>}<div className="text-[11px] text-[var(--t-muted)]">{b.customer_phone ?? b.contacts?.phone ?? ""}</div></td>
                <td className="ttc-td">{b.program_title ?? b.ttc_booking_type?.name ?? "—"}</td>
                <td className="ttc-td whitespace-nowrap">{fmtDate(b.starts_at, tz)}</td>
                <td className="ttc-td"><Badge status={b.status} /></td>
                <td className="ttc-td"><Badge status={b.payment_status} /></td>
                <td className="ttc-td">{amount(b)}</td>
                <td className="ttc-td text-xs">{label(b.journey === "admin" ? b.source : b.journey)}{b.external_ref ? ` · #${b.external_ref}` : ""}</td>
                <td className="ttc-td whitespace-nowrap text-xs">{fmtDate(b.created_at, tz)}</td>
              </tr>))}
          </Table>
          <Pager page={list.page} onChange={setOffset} />
        </>)}
      <Drawer open={!!sel} onClose={() => setSel(null)} title="Booking">{sel && <Detail id={sel} tz={tz} canWrite={canWrite} onChanged={list.reload} />}</Drawer>
    </>
  );
}
