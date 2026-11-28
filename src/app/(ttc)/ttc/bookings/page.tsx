"use client";
import { FilterBar, type FieldDef } from "@/components/ttc/filter-bar";
import { useMemo, useState } from "react";
import { ttcFetch, urlRange, useAction, useTtc, useTz } from "@/components/ttc/api";
import { Badge, Card, Drawer, Empty, ErrorBox, PageHead, Pager, RangeBanner, Skeleton, Table, Toast, fmtDate } from "@/components/ttc/ui";
import { useAuth } from "@/hooks/use-auth";

type Booking = { id: string; status: string; starts_at: string; ends_at: string; customer_timezone: string | null; notes: string | null; payment_required: boolean; ttc_booking_type: { key: string; name: string } | null };
type Types = { types: { key: string; name: string; duration_minutes: number; active: boolean }[] };
type Slot = { slot_start: string; slot_end: string };
const day = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d); // YYYY-MM-DD in account tz
const time = (iso: string, tz: string) => new Intl.DateTimeFormat("en-IN", { timeStyle: "short", timeZone: tz }).format(new Date(iso));
const STATUSES = ["", "pending", "confirmed", "cancelled", "completed", "no_show"];

function Slots({ typeKey, tz, onPick, label }: { typeKey: string; tz: string; onPick: (iso: string) => void; label: string }) {
  const [date, setDate] = useState(day(new Date(), tz));
  const q = useTtc<Slot[]>(typeKey ? `/bookings/availability?type=${encodeURIComponent(typeKey)}&from=${date}&to=${date}` : null);
  return (
    <div>
      <input type="date" aria-label="Date" className="ttc-input mb-3 !w-44" value={date} onChange={(e) => setDate(e.target.value)} />
      {q.loading ? <Skeleton rows={1} /> : q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : !q.data?.length ? <Empty title="No free slots this day" /> : (
        <div className="flex flex-wrap gap-2">{q.data.map((s) => <button key={s.slot_start} className="ttc-btn sm" onClick={() => onPick(s.slot_start)}>{label} {time(s.slot_start, tz)}</button>)}</div>)}
      <p className="mt-2 text-[11px] text-[var(--t-muted)]">Times shown in {tz}.</p>
    </div>
  );
}

function Detail({ id, tz, onChanged, canWrite }: { id: string; tz: string; onChanged: () => void; canWrite: boolean }) {
  const q = useTtc<{ booking: Booking; history: { id: string; created_at: string; [k: string]: unknown }[] }>(`/bookings/${id}`);
  const a = useAction(); const [resched, setResched] = useState(false); const [confirmCancel, setConfirmCancel] = useState(false);
  if (q.loading) return <Skeleton />;
  if (q.error) return <ErrorBox error={q.error} onRetry={q.reload} />;
  const b = q.data!.booking; const live = b.status === "pending" || b.status === "confirmed";
  const act = async (body: Record<string, unknown>, ok: string) => { if (await a.run(() => ttcFetch(`/bookings/${id}`, { method: "POST", body }), ok)) { setResched(false); setConfirmCancel(false); q.reload(); onChanged(); } };
  return (
    <div className="space-y-4 text-sm">
      <p><b>{b.ttc_booking_type?.name ?? "Booking"}</b> <Badge status={b.status} /></p>
      <p>{fmtDate(b.starts_at, tz)} <span className="text-xs text-[var(--t-muted)]">({tz})</span></p>
      {b.customer_timezone && b.customer_timezone !== tz && <p className="text-xs text-[var(--t-muted)]">Customer local: {fmtDate(b.starts_at, b.customer_timezone)} ({b.customer_timezone})</p>}
      {b.notes && <p className="rounded-lg bg-[var(--t-field)] p-3 text-xs">{b.notes}</p>}
      {canWrite ? (
        <Card title="Actions">
          <div className="flex flex-wrap gap-2">
            {b.status === "pending" && <button className="ttc-btn primary" disabled={a.busy} onClick={() => act({ action: "confirm" }, "Booking confirmed")}>Confirm</button>}
            {live && <button className="ttc-btn" disabled={a.busy} onClick={() => setResched((r) => !r)}>Reschedule</button>}
            {live && <button className="ttc-btn danger" disabled={a.busy} onClick={() => setConfirmCancel(true)}>Cancel</button>}
            {b.status === "confirmed" && <><button className="ttc-btn" disabled={a.busy} onClick={() => act({ action: "complete" }, "Marked completed")}>Complete</button><button className="ttc-btn" disabled={a.busy} onClick={() => act({ action: "no_show" }, "Marked no-show")}>No-show</button></>}
          </div>
          {confirmCancel && <div role="alertdialog" className="mt-3 rounded-xl bg-rose-50 p-3 text-xs">Cancel this booking?<button className="ttc-btn sm danger ml-2" disabled={a.busy} onClick={() => act({ action: "cancel" }, "Booking cancelled")}>Yes, cancel</button><button className="ttc-btn sm ml-2" onClick={() => setConfirmCancel(false)}>Keep</button></div>}
          {resched && b.ttc_booking_type && <div className="mt-3"><Slots typeKey={b.ttc_booking_type.key} tz={tz} label="Move to" onPick={(iso) => act({ action: "reschedule", starts_at: iso }, "Rescheduled")} /></div>}
          <div className="mt-2"><Toast msg={a.msg} /></div>
        </Card>) : <p className="text-xs text-[var(--t-muted)]">Viewers cannot change bookings.</p>}
      <Card title="History">{q.data!.history?.length ? <ul className="space-y-1 text-xs">{q.data!.history.map((h) => <li key={h.id}>{fmtDate(h.created_at, tz)} — {String(h.event ?? "")}{(h.detail as {note?: string} | null)?.note ? ` · ${(h.detail as {note?: string}).note}` : ""}</li>)}</ul> : <Empty title="No history" />}</Card>
    </div>
  );
}

function NewBooking({ types, tz, onDone }: { types: Types["types"]; tz: string; onDone: () => void }) {
  const [type, setType] = useState(types.find((t) => t.active)?.key ?? ""); const [personId, setPersonId] = useState(""); const a = useAction();
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return (
    <Card title="New booking" className="mt-5">
      <div className="mb-3 flex flex-wrap gap-3">
        <select aria-label="Booking type" className="ttc-input !w-52" value={type} onChange={(e) => setType(e.target.value)}>{types.filter((t) => t.active).map((t) => <option key={t.key} value={t.key}>{t.name} · {t.duration_minutes}m</option>)}</select>
        <input aria-label="Person ID" className="ttc-input !w-80" placeholder="Person ID (from People)" value={personId} onChange={(e) => setPersonId(e.target.value.trim())} />
      </div>
      {!UUID.test(personId) ? <p className="text-xs text-[var(--t-muted)]">Enter a valid person ID to see slots.</p> :
        <Slots typeKey={type} tz={tz} label="Book" onPick={(iso) => void a.run(() => ttcFetch("/bookings", { method: "POST", body: { type_key: type, starts_at: iso, person_id: personId, idempotency_key: `ui-${personId}-${iso}` } }), "Booking created").then((ok) => ok && onDone())} />}
      <div className="mt-2"><Toast msg={a.msg} /></div>
      <p className="mt-1 text-[11px] text-[var(--t-muted)]">Double-booking is rejected by the server (conflicts return an error).</p>
    </Card>
  );
}

const FILTER_FIELDS: FieldDef[] = [
  { key: "status", label: "Status", type: "enum", options: STATUSES.filter(Boolean) },
  { key: "source", label: "Source", type: "enum", options: ["admin", "whatsapp", "wordpress", "api"] },
  { key: "starts_at", label: "Starts", type: "date" },
];
export default function Bookings() {
  const [fq, setFq] = useState(""); const [rng, setRng] = useState(urlRange);
  const { accountRole } = useAuth(); const canWrite = accountRole === "owner" || accountRole === "admin" || accountRole === "agent";
  const tz = useTz(); const [status, setStatus] = useState(""); const [offset, setOffset] = useState(0); const [sel, setSel] = useState<string | null>(null);
  const [range, setRange] = useState(14);
  const [now] = useState(() => Date.now());
  // A range handed over by a dashboard KPI card wins over the "next N days" selector until cleared.
  const { from, to } = useMemo(() => rng ?? ({ from: new Date(now - 864e5).toISOString(), to: new Date(now + range * 864e5).toISOString() }), [range, now, rng]);
  const list = useTtc<Booking[]>(`/bookings?limit=25&offset=${offset}&from=${from}&to=${to}${status ? `&status=${status}` : ""}${fq}`);
  const types = useTtc<Types>("/bookings/types");
  const grouped = useMemo(() => { const m = new Map<string, Booking[]>(); (list.data ?? []).forEach((b) => { const k = day(new Date(b.starts_at), tz); m.set(k, [...(m.get(k) ?? []), b]); }); return [...m]; }, [list.data, tz]);
  return (
    <>
      <PageHead title="Bookings" sub={`Times in ${tz}`}>
        <select aria-label="Range" className="ttc-input !w-36" value={range} onChange={(e) => { setRange(+e.target.value); setOffset(0); }}><option value={7}>Next 7 days</option><option value={14}>Next 14 days</option><option value={60}>Next 60 days</option></select>
        <select aria-label="Status" className="ttc-input !w-40" value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}>{STATUSES.map((s) => <option key={s} value={s}>{s ? s.replace("_", " ") : "All statuses"}</option>)}</select>
      </PageHead>
      <RangeBanner range={rng} onClear={() => { setRng(null); setOffset(0); window.history.replaceState(null, "", window.location.pathname); }} />
      <FilterBar module="bookings" fields={FILTER_FIELDS} onChange={(x) => { setFq(x); setOffset(0); }} />
      {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : list.loading && !list.data ? <Skeleton /> : !list.data?.length ? <Empty title="No bookings in this range" /> : (
        <>
          <div className="mb-4 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {grouped.map(([d, items]) => <Card key={d} title={d}>{items.map((b) => <button key={b.id} className="flex w-full items-center gap-2 py-1 text-left text-xs hover:underline" onClick={() => setSel(b.id)}><span className="w-16 font-semibold">{time(b.starts_at, tz)}</span><span className="truncate">{b.ttc_booking_type?.name}</span><span className="ml-auto"><Badge status={b.status} /></span></button>)}</Card>)}
          </div>
          <Table head={["When", "Type", "Status", "Payment"]}>
            {list.data.map((b) => <tr key={b.id} className="cursor-pointer hover:bg-[var(--t-field)]" onClick={() => setSel(b.id)}><td className="ttc-td">{fmtDate(b.starts_at, tz)}</td><td className="ttc-td">{b.ttc_booking_type?.name ?? "—"}</td><td className="ttc-td"><Badge status={b.status} /></td><td className="ttc-td">{b.payment_required ? "Required" : "—"}</td></tr>)}
          </Table>
          <Pager page={list.page} onChange={setOffset} />
        </>)}
      {canWrite && types.data?.types?.length ? <NewBooking types={types.data.types} tz={tz} onDone={list.reload} /> : null}
      <Drawer open={!!sel} onClose={() => setSel(null)} title="Booking">{sel && <Detail id={sel} tz={tz} canWrite={canWrite} onChanged={list.reload} />}</Drawer>
    </>
  );
}
