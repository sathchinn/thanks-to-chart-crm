"use client";
import Link from "next/link";
import { useState } from "react";
import { ttcFetch, useAction, useTtc } from "@/components/ttc/api";
import { FilterBar, type FieldDef } from "@/components/ttc/filter-bar";
import { Badge, ErrorBox, PageHead, Skeleton, Toast, fmtDate } from "@/components/ttc/ui";
import { useAuth } from "@/hooks/use-auth";

type Stage = { id: string; name: string; color: string; stage_key: string };
type Deal = { person_id: string | null; conversation_id: string | null; id: string; title: string; value: number; currency: string; status: string; stage_id: string; stage_locked: boolean; stage_changed_at: string; contacts: { name: string | null; phone_number: string | null } | null };
type Board = { pipeline_id: string; stages: Stage[]; deals: Deal[]; totals: Record<string, number> };
type Person = { id: string; display_name: string | null };
const FIELDS: FieldDef[] = [
  { key: "status", label: "Deal status", type: "enum", options: ["open", "won", "lost"] },
  { key: "value", label: "Value", type: "number" },
  { key: "created_at", label: "Created", type: "date" },
  { key: "stage_changed_at", label: "Last stage change", type: "date" },
];

function AddDeal({ onAdded }: { onAdded: () => void }) {
  const [q, setQ] = useState(""); const a = useAction();
  const res = useTtc<Person[]>(q.trim().length >= 2 ? `/people?limit=5&q=${encodeURIComponent(q.trim())}` : null);
  return (
    <div className="ttc-card mb-4 p-3">
      <input aria-label="Find a person to add" className="ttc-input !w-72" placeholder="Add a person to the pipeline (search username, phone)" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="mt-2 space-y-1 text-sm">
        {res.data?.map((p) => (
          <li key={p.id} className="flex items-center gap-2">{p.display_name ?? "Unnamed"}
            <button className="ttc-btn sm" disabled={a.busy} onClick={async () => { if (await a.run(() => ttcFetch("/pipeline", { method: "POST", body: { person_id: p.id } }), "Added to New Lead")) { setQ(""); onAdded(); } }}>Add</button>
          </li>))}
        {q.trim().length >= 2 && res.data && !res.data.length && <li className="text-xs text-[var(--t-muted)]">No matching people.</li>}
      </ul>
      <Toast msg={a.msg} />
    </div>
  );
}

export function PipelineBoard({ embedded = false }: { embedded?: boolean }) {
  const { accountRole } = useAuth(); const canWrite = accountRole !== "viewer";
  const [fq, setFq] = useState(""); const [moved, setMoved] = useState<Record<string, string>>({}); const [drag, setDrag] = useState<string | null>(null);
  const q = useTtc<Board>(`/pipeline?limit=100${fq}`);
  const a = useAction();
  const move = async (deal: Deal, to: Stage) => {
    const from = moved[deal.id] ?? deal.stage_id; if (from === to.id) return;
    setMoved((m) => ({ ...m, [deal.id]: to.id })); // optimistic
    const ok = await a.run(() => ttcFetch(`/pipeline/${deal.id}`, { method: "POST", body: { to: to.stage_key } }), `Moved to ${to.name}`);
    if (!ok) setMoved((m) => { const n = { ...m }; delete n[deal.id]; return n; });
    else { setMoved({}); q.reload(); }
  };
  const sync = () => a.run(async () => { await ttcFetch("/pipeline/evaluate", { method: "POST", body: {} }); await q.reload(); }, "Automatic stages synced");
  const stages = q.data?.stages ?? []; const deals = q.data?.deals ?? [];
  return (
    <>
      {embedded ? (
        <div className="mb-3 flex items-center gap-3"><h2 className="text-base font-semibold">Sales Pipeline</h2><Link href="/ttc/pipeline" className="ttc-btn sm ml-auto">Open full pipeline</Link></div>
      ) : (<>
      <PageHead title="Sales Pipeline" sub="Stages move automatically from verified events; drag to override">
        {canWrite && <button className="ttc-btn" disabled={a.busy} onClick={sync}>Sync automatic stages</button>}
      </PageHead>
      <FilterBar module="pipeline" fields={FIELDS} onChange={setFq} />
      {canWrite && <AddDeal onAdded={q.reload} />}
      </>)}
      <Toast msg={a.msg} />
      {q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : q.loading && !q.data ? <Skeleton /> : (
        <div className="overflow-x-auto"><div className="grid min-w-[1100px] grid-cols-5 gap-3" data-testid="kanban">
          {stages.map((s) => {
            const col = deals.filter((d) => (moved[d.id] ?? d.stage_id) === s.id);
            return (
              <section key={s.id} aria-label={s.name} className="min-w-[210px] rounded-2xl bg-[var(--t-field)] p-3"
                onDragOver={(e) => canWrite && e.preventDefault()} onDrop={(e) => { e.preventDefault(); const d = deals.find((x) => x.id === drag); setDrag(null); if (d && canWrite) void move(d, s); }}>
                <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold"><span className="h-2 w-2 rounded-full" style={{ background: s.color }} />{s.name}<span className="ml-auto text-xs text-[var(--t-muted)]">{q.data?.totals[s.id] ?? 0}</span></h2>
                <ul className="space-y-2">
                  {col.map((d) => (
                    <li key={d.id} draggable={canWrite} onDragStart={() => setDrag(d.id)} onDragEnd={() => setDrag(null)} className="ttc-card cursor-grab p-3 text-sm">
                      <p className="font-medium">{d.person_id ? <Link className="hover:underline" href={`/ttc/people?open=${d.person_id}`}>{d.title}</Link> : d.title}</p>
                      <p className="text-xs text-[var(--t-muted)]">{d.contacts?.phone_number ?? d.contacts?.name ?? "—"}</p>
                      <p className="mt-1 flex items-center gap-2 text-xs">{d.conversation_id && <Link className="underline" href={`/ttc/inbox?c=${d.conversation_id}`}>Chat</Link>}{d.value ? `${d.currency} ${d.value}` : ""}{d.stage_locked && <Badge status="manual lock" tone="warn" />}<span className="ml-auto text-[var(--t-muted)]">{fmtDate(d.stage_changed_at)}</span></p>
                      {canWrite && <select aria-label={`Move ${d.title}`} className="ttc-input mt-2 !py-1 text-xs" value={moved[d.id] ?? d.stage_id} onChange={(e) => { const t = stages.find((x) => x.id === e.target.value); if (t) void move(d, t); }}>{stages.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
                    </li>))}
                  {!col.length && <li className="py-4 text-center text-xs text-[var(--t-muted)]">No deals</li>}
                </ul>
              </section>);
          })}
        </div></div>)}
      {q.data && q.page && q.page.total > deals.length && <p className="mt-3 text-xs text-[var(--t-muted)]">Showing {deals.length} of {q.page.total} deals; narrow with filters. Stage counts above are exact.</p>}
    </>
  );
}
