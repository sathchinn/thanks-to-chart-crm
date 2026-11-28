"use client";
import { FilterBar, type FieldDef } from "@/components/ttc/filter-bar";
import { useState } from "react";
import { ttcFetch, useAction, useTtc } from "@/components/ttc/api";
import { Badge, Card, Drawer, Empty, ErrorBox, PageHead, Pager, Skeleton, Table, Toast, Unavailable, fmtDate } from "@/components/ttc/ui";
import { useAuth } from "@/hooks/use-auth";

type Trial = { id: string; person_id: string; username_norm: string | null; access_status: string; requested_at: string; granted_at: string | null; end_date: string | null };
type Detail = { trial: Trial; history: { id: string; created_at: string; [k: string]: unknown }[] };
const STATUSES = ["", "pending", "under_review", "approved", "active", "expired", "rejected", "revoked"];
// Mirrors the server transition endpoint (POST /api/ttc/trials/:id { to }); the server is the authority.
const ACTIONS: { to: string; label: string; from: string[]; danger?: boolean }[] = [
  { to: "under_review", label: "Mark under review", from: ["pending", "reserved"] },
  { to: "approved", label: "Approve", from: ["pending", "reserved", "under_review"] },
  { to: "rejected", label: "Reject", from: ["pending", "reserved", "under_review"], danger: true },
  { to: "revoked", label: "Revoke access", from: ["approved", "active"], danger: true },
];
const daysLeft = (d: string | null) => (d ? Math.ceil((new Date(d + "T23:59:59").getTime() - Date.now()) / 864e5) : null);

function Expiry({ t, reminder }: { t: Trial; reminder: number }) {
  if (!t.end_date) return <span className="text-[var(--t-muted)]">—</span>;
  const n = daysLeft(t.end_date)!;
  const live = t.access_status === "active";
  return <span>{t.end_date}{live && (n < 0 ? <span className="ml-2 text-[var(--t-bad)]">overdue</span> : <span className={`ml-2 ${n <= reminder ? "text-[var(--t-warn)]" : "text-[var(--t-muted)]"}`}>{n}d left{n <= reminder ? " · reminder window" : ""}</span>)}</span>;
}

type Grant = { id: string; status: string; pending_action: string | null; expires_at: string | null; last_error: string | null };
/** Access confirmation / extension for the trial's access grant (all transitions are enforced in SQL). */
function Access({ trialId, onChanged }: { trialId: string; onChanged: () => void }) {
  const g = useTtc<Grant[]>(`/access?source_id=${trialId}&limit=1`);
  const a = useAction(); const [ext, setExt] = useState(""); const [ref, setRef] = useState("");
  const grant = g.data?.[0];
  if (g.loading) return <Skeleton rows={1} />;
  if (g.error) return <ErrorBox error={g.error} onRetry={g.reload} />;
  if (!grant) return <p className="mt-3 text-xs text-[var(--t-muted)]">No access grant yet — it is created when the trial is approved.</p>;
  const act = async (action: string, extra: object = {}) => { if (await a.run(() => ttcFetch(`/access/${grant.id}`, { method: "POST", body: { action, ...extra } }), "Access updated")) { g.reload(); onChanged(); } };
  const live = grant.status === "active" || grant.status === "suspended";
  return (
    <div className="mt-3 space-y-2 rounded-xl bg-[var(--t-field)] p-3 text-xs">
      <p><b>Access</b> <Badge status={grant.status} />{grant.pending_action && <span className="ml-2">pending: {grant.pending_action}</span>}{grant.expires_at && <span className="ml-2">expires {fmtDate(grant.expires_at)}</span>}</p>
      {grant.last_error && <p className="text-[var(--t-bad)]">Last error: {grant.last_error}</p>}
      {(grant.status === "pending_grant" || grant.pending_action) && (
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="External reference" className="ttc-input !w-48" placeholder="External ref (optional)" maxLength={200} value={ref} onChange={(e) => setRef(e.target.value)} />
          <button className="ttc-btn sm primary" disabled={a.busy} onClick={() => act("confirm", { external_ref: ref || undefined })}>Confirm access done</button>
          <button className="ttc-btn sm" disabled={a.busy} onClick={() => act("fail", { error: "Operator could not complete the external step" })}>Mark failed</button>
        </div>)}
      {live && !grant.pending_action && (
        <div className="flex flex-wrap items-center gap-2">
          <input type="date" aria-label="New expiry" className="ttc-input !w-40" value={ext} onChange={(e) => setExt(e.target.value)} />
          <button className="ttc-btn sm" disabled={a.busy || !ext} onClick={() => act("extend", { expires_at: `${ext}T23:59:59+05:30` })}>Extend</button>
          {grant.status === "active" ? <button className="ttc-btn sm" disabled={a.busy} onClick={() => act("suspend")}>Suspend</button> : <button className="ttc-btn sm" disabled={a.busy} onClick={() => act("resume")}>Resume</button>}
        </div>)}
      <Toast msg={a.msg} />
    </div>
  );
}

function NewTrial({ onDone }: { onDone: () => void }) {
  const [q, setQ] = useState(""); const [pid, setPid] = useState<string | null>(null); const [user, setUser] = useState(""); const a = useAction();
  const res = useTtc<{ id: string; display_name: string | null }[]>(!pid && q.trim().length >= 2 ? `/people?limit=5&q=${encodeURIComponent(q.trim())}` : null);
  return (
    <form className="space-y-3 text-sm" onSubmit={async (e) => { e.preventDefault(); if (pid && await a.run(() => ttcFetch("/trials", { method: "POST", body: { person_id: pid, username: user } }), "Trial created")) { setPid(null); setQ(""); setUser(""); onDone(); } }}>
      <input aria-label="Find person" className="ttc-input" placeholder="Find person (name, phone)" value={q} onChange={(e) => { setQ(e.target.value); setPid(null); }} />
      {res.data?.map((p) => <button type="button" key={p.id} className="ttc-btn sm mr-2" onClick={() => { setPid(p.id); setQ(p.display_name ?? "Selected"); }}>{p.display_name ?? "Unnamed"}</button>)}
      <input aria-label="TradingView username" className="ttc-input" placeholder="TradingView username" required maxLength={30} value={user} onChange={(e) => setUser(e.target.value)} />
      <button className="ttc-btn primary" disabled={a.busy || !pid || !user.trim()}>Create trial request</button>
      <Toast msg={a.msg} />
    </form>
  );
}

function Detail({ id, onChanged, admin }: { id: string; onChanged: () => void; admin: boolean }) {
  const q = useTtc<Detail>(`/trials/${id}`);
  const a = useAction();
  const [note, setNote] = useState(""); const [pending, setPending] = useState<string | null>(null);
  if (q.loading) return <Skeleton />;
  if (q.error) return <ErrorBox error={q.error} onRetry={q.reload} />;
  const t = q.data!.trial;
  const go = async (to: string) => {
    if (await a.run(() => ttcFetch(`/trials/${id}`, { method: "POST", body: { to, note: note || undefined } }), "Trial updated")) { setPending(null); setNote(""); q.reload(); onChanged(); }
  };
  const avail = ACTIONS.filter((x) => x.from.includes(t.access_status));
  return (
    <div className="space-y-4 text-sm">
      <p><b>{t.username_norm ?? "—"}</b> <Badge status={t.access_status} /></p>
      <p className="text-xs text-[var(--t-muted)]">Requested {fmtDate(t.requested_at)} · Granted {fmtDate(t.granted_at)} · Ends {t.end_date ?? "—"}</p>
      {t.access_status === "approved" && <p className="rounded-lg bg-amber-50 p-3 text-xs">Access is pending manual TradingView grant. The trial becomes active only after an operator confirms access (Phase 3 access flow) — no automatic TradingView change is made.</p>}
      {admin ? (
        <Card title="Decision">
          <input className="ttc-input mb-3" placeholder="Note (optional)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            {avail.length ? avail.map((x) => <button key={x.to} className={`ttc-btn ${x.danger ? "danger" : "primary"}`} disabled={a.busy} onClick={() => (x.danger ? setPending(x.to) : go(x.to))}>{x.label}</button>) : <span className="text-xs text-[var(--t-muted)]">No decisions available in this status.</span>}
          </div>
          {pending && <div role="alertdialog" className="mt-3 rounded-xl bg-rose-50 p-3 text-xs">Confirm “{pending}”?<button className="ttc-btn sm danger ml-2" disabled={a.busy} onClick={() => go(pending)}>Confirm</button><button className="ttc-btn sm ml-2" onClick={() => setPending(null)}>Cancel</button></div>}
          <div className="mt-2"><Toast msg={a.msg} /></div>
          <Access trialId={id} onChanged={() => { q.reload(); onChanged(); }} />
        </Card>
      ) : <Unavailable what="Decisions" why="Admin role required." />}
      <Card title="History">
        {q.data!.history?.length ? <ul className="space-y-1 text-xs">{q.data!.history.map((h) => <li key={h.id}>{fmtDate(h.created_at)} — {String(h.event ?? "")}{(h.detail as {note?: string} | null)?.note ? ` · ${(h.detail as {note?: string}).note}` : ""}</li>)}</ul> : <Empty title="No history" />}
      </Card>
    </div>
  );
}

const FILTER_FIELDS: FieldDef[] = [
  { key: "status", label: "Status", type: "enum", options: STATUSES.filter(Boolean) },
  { key: "product", label: "Product", type: "text" },
  { key: "username", label: "TradingView username", type: "text" },
  { key: "requested_at", label: "Requested", type: "date" },
  { key: "expires_at", label: "Expires", type: "date" },
];
const urlParam = (k: string) => (typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get(k) ?? "");
export default function Trials() {
  const [fq, setFq] = useState(""); const [newOpen, setNewOpen] = useState(false); const [expiring] = useState(() => urlParam("expiring"));
  const { accountRole } = useAuth();
  const admin = accountRole === "admin" || accountRole === "owner";
  const [status, setStatus] = useState(() => (STATUSES.includes(urlParam("status")) ? urlParam("status") : "")); const [offset, setOffset] = useState(0); const [sel, setSel] = useState<string | null>(null);
  const list = useTtc<Trial[]>(`/trials?limit=25&offset=${offset}${status ? `&status=${status}` : ""}${expiring ? `&expiring=${encodeURIComponent(expiring)}` : ""}${fq}`);
  const settings = useTtc<{ trial_reminder_days?: number } | null>("/settings");
  const reminder = settings.data?.trial_reminder_days ?? 2;
  return (
    <>
      <PageHead title="Trials">
        <button className="ttc-btn primary" onClick={() => setNewOpen(true)}>New trial</button>
        <select aria-label="Filter by status" className="ttc-input !w-44" value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}>
          {STATUSES.map((s) => <option key={s} value={s}>{s ? s.replace("_", " ") : "All statuses"}</option>)}
        </select>
      </PageHead>
      <FilterBar module="trials" fields={FILTER_FIELDS} onChange={(x) => { setFq(x); setOffset(0); }} />
      {expiring && <p className="mb-3 text-xs text-[var(--t-muted)]">Showing active trials expiring within {expiring} days.</p>}
      {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : list.loading && !list.data ? <Skeleton /> : !list.data?.length ? <Empty title="No trials" hint="Trial requests arrive from your intake channel; duplicate and eligibility checks run server-side." /> : (
        <>
          <Table head={["TradingView username", "Status", "Requested", "Ends"]}>
            {list.data.map((t) => (
              <tr key={t.id} className="cursor-pointer hover:bg-[var(--t-field)]" onClick={() => setSel(t.id)}>
                <td className="ttc-td font-medium"><button className="underline-offset-2 hover:underline" onClick={() => setSel(t.id)}>{t.username_norm ?? "—"}</button></td>
                <td className="ttc-td"><Badge status={t.access_status} /></td><td className="ttc-td">{fmtDate(t.requested_at)}</td><td className="ttc-td"><Expiry t={t} reminder={reminder} /></td>
              </tr>))}
          </Table>
          <Pager page={list.page} onChange={setOffset} />
        </>)}
      <Drawer open={newOpen} onClose={() => setNewOpen(false)} title="New trial"><NewTrial onDone={() => { setNewOpen(false); list.reload(); }} /></Drawer>
      <Drawer open={!!sel} onClose={() => setSel(null)} title="Trial">{sel && <Detail id={sel} admin={admin} onChanged={list.reload} />}</Drawer>
    </>
  );
}
