"use client";
import { FilterBar, type FieldDef } from "@/components/ttc/filter-bar";
import { useEffect, useState } from "react";
import { ttcFetch, urlRange, useAction, useTtc } from "@/components/ttc/api";
import { Badge, Card, Drawer, Empty, ErrorBox, PageHead, Pager, Skeleton, RangeBanner, Table, Toast, Unavailable, fmtDate } from "@/components/ttc/ui";
import { useAuth } from "@/hooks/use-auth";

type Ident = { id: string; kind: string; value_norm: string; valid_to: string | null };
type Person = { id: string; display_name: string | null; tags: string[]; custom_fields?: Record<string, string> | null; created_at: string; ttc_identifier: Ident[] };
type Detail = { person: Person & { ttc_identifier: Ident[] }; trials: { id: string; access_status: string; end_date: string | null; requested_at: string }[]; bookings: { id: string; status: string; starts_at: string }[]; access: { id: string; status: string; product: string }[] };
type Note = { id: string; body: string; created_at: string; kind?: string; outcome?: string | null; follow_up_at?: string | null; follow_up_done_at?: string | null; person_id?: string; ttc_person?: { display_name: string | null } | null };
const OUTCOMES = ["interested", "not_interested", "no_answer", "call_back", "wrong_number", "other"];
const nice = (v: string) => v.replace(/_/g, " ");
type Dupe = { id: string; reason: string; person_id: string | null; other_person_id: string | null; username_norm: string | null; created_at: string };
type Ev = { [k: string]: unknown };

const ids = (p: Person, kind: string) => p.ttc_identifier?.filter((i) => !i.valid_to && i.kind.includes(kind)).map((i) => i.value_norm).join(", ") || "—";

/** Tags + custom fields editor (PATCH /people/:id; audited server-side). Custom field keys are the same ones used by filters/segments. */
function Fields({ p, onSaved }: { p: Person; onSaved: () => void }) {
  const a = useAction();
  const [tags, setTags] = useState(() => p.tags ?? []); const [tag, setTag] = useState("");
  const [cf, setCf] = useState<[string, string][]>(() => Object.entries(p.custom_fields ?? {}).map(([k, v]) => [k, String(v)]));
  const addTag = () => { const t = tag.trim(); if (t && !tags.includes(t) && tags.length < 50) setTags([...tags, t]); setTag(""); };
  const save = () => a.run(() => ttcFetch(`/people/${p.id}`, { method: "PATCH", body: { tags, custom_fields: Object.fromEntries(cf.filter(([k]) => /^[A-Za-z0-9_]{1,40}$/.test(k.trim())).map(([k, v]) => [k.trim(), v])) } }), "Saved").then((ok) => ok && onSaved());
  return (
    <Card title="Tags & custom fields">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {tags.map((t) => <span key={t} className="flex items-center gap-1 rounded-full bg-[var(--t-field)] px-2 py-1 text-xs">{t}<button type="button" aria-label={`Remove tag ${t}`} onClick={() => setTags(tags.filter((x) => x !== t))}>✕</button></span>)}
        <input aria-label="Add tag" className="ttc-input !w-32 !py-1" placeholder="Add tag" maxLength={40} value={tag} onChange={(e) => setTag(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }} />
      </div>
      {cf.map(([k, v], i) => (
        <div key={i} className="mb-2 flex gap-2">
          <input aria-label="Field name" className="ttc-input !w-36" placeholder="field_name" maxLength={40} value={k} onChange={(e) => setCf(cf.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} />
          <input aria-label="Field value" className="ttc-input" maxLength={200} value={v} onChange={(e) => setCf(cf.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />
          <button type="button" className="ttc-btn sm" aria-label="Remove field" onClick={() => setCf(cf.filter((_, j) => j !== i))}>✕</button>
        </div>))}
      <div className="flex gap-2"><button type="button" className="ttc-btn sm" onClick={() => setCf([...cf, ["", ""]])}>+ Custom field</button><button type="button" className="ttc-btn sm primary" disabled={a.busy} onClick={save}>Save</button></div>
      <Toast msg={a.msg} />
    </Card>
  );
}

/** Add a plain note or a cold-call log (outcome + optional follow-up date). */
function NoteForm({ personId, onSaved }: { personId: string; onSaved: () => void }) {
  const [kind, setKind] = useState<"note" | "call">("note"); const [body, setBody] = useState(""); const [outcome, setOutcome] = useState(""); const [fu, setFu] = useState(""); const a = useAction();
  return (
    <form className="mb-3 space-y-2" onSubmit={async (e) => { e.preventDefault(); if (!body.trim()) return;
      const payload = { body, kind, outcome: kind === "call" && outcome ? outcome : undefined, follow_up_at: fu ? `${fu}T09:00:00+05:30` : undefined };
      if (await a.run(() => ttcFetch(`/people/${personId}/notes`, { method: "POST", body: payload }), kind === "call" ? "Call logged" : "Note added")) { setBody(""); setOutcome(""); setFu(""); onSaved(); } }}>
      <div className="flex gap-2" role="group" aria-label="Entry type">
        {(["note", "call"] as const).map((k) => <button key={k} type="button" aria-pressed={kind === k} className={`ttc-btn sm ${kind === k ? "primary" : ""}`} onClick={() => setKind(k)}>{k === "call" ? "Cold call" : "Note"}</button>)}
      </div>
      <textarea aria-label="Note text" className="ttc-input min-h-[70px]" placeholder={kind === "call" ? "What did they say?" : "Add a note"} value={body} maxLength={5000} onChange={(e) => setBody(e.target.value)} />
      {kind === "call" && <div className="flex flex-wrap gap-2">
        <select aria-label="Call outcome" className="ttc-input !w-44" value={outcome} onChange={(e) => setOutcome(e.target.value)}><option value="">Outcome…</option>{OUTCOMES.map((o) => <option key={o} value={o}>{nice(o)}</option>)}</select>
        <label className="flex items-center gap-1 text-xs">Follow up on <input type="date" aria-label="Follow-up date" className="ttc-input !w-40" value={fu} onChange={(e) => setFu(e.target.value)} /></label>
      </div>}
      <button className="ttc-btn primary" disabled={a.busy || !body.trim()}>{kind === "call" ? "Log call" : "Add note"}</button><Toast msg={a.msg} />
    </form>
  );
}
function NoteRow({ x, onChanged, showPerson, onOpen }: { x: Note; onChanged: () => void; showPerson?: boolean; onOpen?: (id: string) => void }) {
  const a = useAction(); const [now] = useState(() => Date.now()); const pending = x.follow_up_at && !x.follow_up_done_at; const overdue = pending && new Date(x.follow_up_at!).getTime() < now;
  return (
    <div className="border-t border-[var(--t-line)] py-2 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        {showPerson && x.person_id && <button className="font-semibold underline-offset-2 hover:underline" onClick={() => onOpen?.(x.person_id!)}>{x.ttc_person?.display_name ?? "Unnamed"}</button>}
        {x.kind === "call" && <Badge status="call" tone="mute" />}{x.outcome && <Badge status={nice(x.outcome)} tone={x.outcome === "interested" ? "good" : "mute"} />}
      </p>
      <p className="whitespace-pre-wrap">{x.body}</p>
      <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--t-muted)]">{fmtDate(x.created_at)}
        {x.follow_up_at && <span className={overdue ? "text-[var(--t-bad)]" : ""}>· follow-up {fmtDate(x.follow_up_at)}{x.follow_up_done_at ? " (done)" : overdue ? " (overdue)" : ""}</span>}
        {x.follow_up_at && <button className="ttc-btn sm" disabled={a.busy} onClick={() => a.run(() => ttcFetch(`/notes?id=${x.id}`, { method: "PATCH", body: { done: !x.follow_up_done_at } }), "Updated").then((ok) => { if (ok) onChanged(); })}>{x.follow_up_done_at ? "Reopen" : "Mark done"}</button>}
      </p>
    </div>
  );
}
/** All notes and calls across customers: search, filter, follow-ups due. */
function NotesCenter({ onOpen }: { onOpen: (id: string) => void }) {
  const [q, setQ] = useState(""); const [kind, setKind] = useState(""); const [due, setDue] = useState(false); const [offset, setOffset] = useState(0);
  const list = useTtc<Note[]>(`/notes?limit=20&offset=${offset}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}${kind ? `&kind=${kind}` : ""}${due ? "&due=1" : ""}`);
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Search notes" className="ttc-input !w-48" placeholder="Search notes" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
        <select aria-label="Type" className="ttc-input !w-32" value={kind} onChange={(e) => { setKind(e.target.value); setOffset(0); }}><option value="">All</option><option value="note">Notes</option><option value="call">Calls</option></select>
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={due} onChange={(e) => { setDue(e.target.checked); setOffset(0); }} />Follow-ups due</label>
      </div>
      {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : list.loading && !list.data ? <Skeleton /> : !list.data?.length ? <Empty title="No notes found" /> : <>{list.data.map((x) => <NoteRow key={x.id} x={x} showPerson onOpen={onOpen} onChanged={list.reload} />)}<Pager page={list.page} onChange={setOffset} /></>}
    </div>
  );
}

function Profile({ id }: { id: string }) {
  const d = useTtc<Detail>(`/people/${id}`);
  const n = useTtc<Note[]>(`/people/${id}/notes`);
  const tl = useTtc<Ev[]>(`/people/${id}/timeline?limit=30`);
  const [body, setBody] = useState("");
  const a = useAction();
  if (d.loading) return <Skeleton />;
  if (d.error) return <ErrorBox error={d.error} onRetry={d.reload} />;
  const p = d.data!.person;
  return (
    <div className="space-y-5 text-sm">
      <div><p className="text-xl font-bold">{p.display_name ?? "Unnamed"}</p>
        <p className="mt-1 text-xs text-[var(--t-muted)]">TradingView: {ids(p, "tradingview")} · Phone: {ids(p, "whatsapp")} · Email: {ids(p, "email")}</p></div>
      <Fields key={p.id + (p.tags ?? []).join()} p={p} onSaved={d.reload} />
      <Card title="Trials & access">
        {d.data!.trials.length ? d.data!.trials.map((t) => <p key={t.id} className="flex gap-2 py-1"><Badge status={t.access_status} /> ends {t.end_date ?? "—"}</p>) : <Empty title="No trials" />}
        {d.data!.access.map((g) => <p key={g.id} className="flex gap-2 py-1">Access {g.product}: <Badge status={g.status} /></p>)}
      </Card>
      <Card title="Bookings">
        {d.data!.bookings.length ? d.data!.bookings.map((b) => <p key={b.id} className="flex gap-2 py-1"><Badge status={b.status} />{fmtDate(b.starts_at)}</p>) : <Empty title="No bookings" />}
      </Card>
      <Card title="Notes & calls">
        <NoteForm personId={id} onSaved={n.reload} />
        {n.data?.length ? n.data.map((x) => <NoteRow key={x.id} x={x} onChanged={n.reload} />) : <p className="text-xs text-[var(--t-muted)]">No notes yet.</p>}
      </Card>
      <Card title="Customer timeline">
        {tl.error ? (tl.error.status === 403 ? <Unavailable what="Timeline" why="Admin role required." /> : <ErrorBox error={tl.error} />) :
          tl.data?.length ? <ul className="space-y-1.5 text-xs">{tl.data.map((e, i) => <li key={i}><b>{String(e.category)}/{String(e.event)}</b> — {fmtDate(String(e.occurred_at))} {e.summary ? `· ${String(e.summary)}` : ""}</li>)}</ul> : <Empty title="No timeline events" />}
      </Card>
    </div>
  );
}

function Duplicates({ onChanged }: { onChanged: () => void }) {
  const { accountRole } = useAuth();
  const isAdmin = accountRole === "admin" || accountRole === "owner";
  const q = useTtc<Dupe[]>("/duplicates?limit=20");
  const a = useAction();
  const [confirm, setConfirm] = useState<Dupe | null>(null);
  const done = async (fn: () => Promise<unknown>, t: string) => { if (await a.run(fn, t)) { setConfirm(null); q.reload(); onChanged(); } };
  return (
    <Card title="Duplicate review" className="mt-5">
      <Toast msg={a.msg} />
      {q.loading ? <Skeleton rows={2} /> : q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : !q.data?.length ? <Empty title="No open duplicates" /> : (
        <ul className="divide-y divide-[var(--t-line)]">
          {q.data.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
              <span>{d.reason}{d.username_norm ? ` · ${d.username_norm}` : ""}</span><span className="text-xs text-[var(--t-muted)]">{fmtDate(d.created_at)}</span>
              <span className="ml-auto flex gap-2">
                <button className="ttc-btn sm" disabled={!isAdmin || a.busy} onClick={() => done(() => ttcFetch(`/duplicates/${d.id}`, { method: "POST", body: { note: "Not the same person" } }), "Dismissed")}>Not a duplicate</button>
                <button className="ttc-btn sm primary" disabled={!isAdmin || !d.person_id || !d.other_person_id || a.busy} onClick={() => setConfirm(d)}>Merge…</button>
              </span>
            </li>))}
        </ul>)}
      {!isAdmin && <p className="mt-2 text-xs text-[var(--t-muted)]">Merging is admin-only.</p>}
      {confirm && (
        <div role="alertdialog" className="mt-3 rounded-xl bg-amber-50 p-4 text-sm">
          <p className="font-semibold">Merge is permanent.</p><p className="mb-2 text-xs">Keeps the first person and merges the second into it.</p>
          <button className="ttc-btn sm danger" disabled={a.busy} onClick={() => done(() => ttcFetch("/people/merge", { method: "POST", body: { keep_person_id: confirm.person_id, drop_person_id: confirm.other_person_id, review_id: confirm.id } }), "Merged")}>Confirm merge</button>
          <button className="ttc-btn sm ml-2" onClick={() => setConfirm(null)}>Cancel</button>
        </div>)}
    </Card>
  );
}

const FILTER_FIELDS: FieldDef[] = [{ key: "person.created_at", label: "Added on", type: "date" }];
export default function People() {
  const [rng, setRng] = useState(urlRange); const [fq, setFq] = useState(""); const [notesOpen, setNotesOpen] = useState(false);
  const [q, setQ] = useState(""); const [dq, setDq] = useState(""); const [offset, setOffset] = useState(0); const [sel, setSel] = useState<string | null>(() => { const o = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("open"); return o && /^[0-9a-f-]{36}$/i.test(o) ? o : null; });
  useEffect(() => { const t = setTimeout(() => { setDq(q.trim()); setOffset(0); }, 300); return () => clearTimeout(t); }, [q]);
  const list = useTtc<Person[]>(`/people?limit=25&offset=${offset}${dq ? `&q=${encodeURIComponent(dq)}` : ""}${rng ? `&from=${encodeURIComponent(rng.from)}&to=${encodeURIComponent(rng.to)}` : ""}${fq}`);
  return (
    <>
      <PageHead title="People"><button className="ttc-btn" onClick={() => setNotesOpen(true)}>Notes &amp; calls</button><input aria-label="Search people" className="ttc-input !w-64" placeholder="Search username, phone, email" value={q} onChange={(e) => setQ(e.target.value)} /></PageHead>
      <RangeBanner range={rng} onClear={() => { setRng(null); setOffset(0); window.history.replaceState(null, "", window.location.pathname); }} />
      <FilterBar module="people" fields={FILTER_FIELDS} onChange={(x) => { setFq(x); setOffset(0); }} />
      {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : list.loading && !list.data ? <Skeleton /> : !list.data?.length ? <Empty title={dq ? "No matches" : "No people yet"} hint="People are created from contacts and trial requests." /> : (
        <>
          <Table head={["Name", "TradingView", "Phone", "Email", "Added"]}>
            {list.data.map((p) => (
              <tr key={p.id} className="cursor-pointer hover:bg-[var(--t-field)]" onClick={() => setSel(p.id)}>
                <td className="ttc-td font-medium"><button className="text-left underline-offset-2 hover:underline" onClick={() => setSel(p.id)}>{p.display_name ?? "Unnamed"}</button></td>
                <td className="ttc-td">{ids(p, "tradingview")}</td><td className="ttc-td">{ids(p, "whatsapp")}</td><td className="ttc-td">{ids(p, "email")}</td><td className="ttc-td">{fmtDate(p.created_at)}</td>
              </tr>))}
          </Table>
          <Pager page={list.page} onChange={setOffset} />
        </>)}
      <Duplicates onChanged={list.reload} />
      <Drawer open={notesOpen} onClose={() => setNotesOpen(false)} title="Notes & calls"><NotesCenter onOpen={(pid) => { setNotesOpen(false); setSel(pid); }} /></Drawer>
      <Drawer open={!!sel} onClose={() => setSel(null)} title="Customer profile">{sel && <Profile id={sel} />}</Drawer>
    </>
  );
}
