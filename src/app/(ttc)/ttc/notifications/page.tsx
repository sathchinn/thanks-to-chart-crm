"use client";
import Link from "next/link";
import { useState } from "react";
import { ttcFetch, useAction, useTtc } from "@/components/ttc/api";
import { FilterBar, type FieldDef } from "@/components/ttc/filter-bar";
import { Badge, Empty, ErrorBox, PageHead, Pager, Skeleton, fmtDate } from "@/components/ttc/ui";

type N = { id: string; type: string; title: string; body: string | null; conversation_id: string | null; read_at: string | null; created_at: string };
const FIELDS: FieldDef[] = [
  { key: "type", label: "Type", type: "enum", options: ["conversation_assigned", "new_customer", "trial_requested"] },
  { key: "created_at", label: "Received", type: "date" },
  { key: "read_at", label: "Read at", type: "date" },
];
const href = (n: N) => (n.conversation_id ? "/ttc/inbox" : n.type === "trial_requested" ? "/ttc/trials" : "/ttc/people");

export default function Notifications() {
  const [unread, setUnread] = useState(false); const [fq, setFq] = useState(""); const [offset, setOffset] = useState(0);
  const q = useTtc<N[]>(`/notifications?limit=25&offset=${offset}${unread ? "&unread=1" : ""}${fq}`);
  const a = useAction();
  const mark = (body: object) => a.run(async () => { await ttcFetch("/notifications", { method: "POST", body }); await q.reload(); }, "Updated");
  return (
    <>
      <PageHead title="Notifications">
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={unread} onChange={(e) => { setUnread(e.target.checked); setOffset(0); }} />Unread only</label>
        <button className="ttc-btn" disabled={a.busy} onClick={() => mark({ all: true })}>Mark all read</button>
      </PageHead>
      <FilterBar module="notifications" fields={FIELDS} withPerson={false} onChange={(x) => { setFq(x); setOffset(0); }} />
      {q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : q.loading && !q.data ? <Skeleton /> : !q.data?.length ? <Empty title="No notifications" hint="New customers, trial requests and assignments appear here in real time." /> : (
        <>
          <ul className="ttc-card divide-y divide-[var(--t-line)]">
            {q.data.map((n) => (
              <li key={n.id} className={`flex flex-wrap items-center gap-3 p-4 text-sm ${n.read_at ? "opacity-70" : ""}`}>
                {!n.read_at && <span aria-label="Unread" className="h-2 w-2 rounded-full bg-[var(--t-primary)]" />}
                <Badge status={n.type.replace("_", " ")} tone="mute" />
                <Link href={href(n)} className="font-medium hover:underline" onClick={() => !n.read_at && mark({ ids: [n.id] })}>{n.title}</Link>
                <span className="text-[var(--t-muted)]">{n.body}</span>
                <span className="ml-auto text-xs text-[var(--t-muted)]">{fmtDate(n.created_at)}</span>
                {!n.read_at && <button className="ttc-btn sm" disabled={a.busy} onClick={() => mark({ ids: [n.id] })}>Mark read</button>}
              </li>))}
          </ul>
          <Pager page={q.page} onChange={setOffset} />
        </>)}
    </>
  );
}
