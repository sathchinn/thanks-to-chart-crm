"use client";
import Link from "next/link";
import { useState } from "react";
import { ttcFetch, useAction, useTtc } from "@/components/ttc/api";
import { Badge, Empty, ErrorBox, PageHead, Pager, Skeleton, Table, Toast, fmtDate } from "@/components/ttc/ui";
import { useAuth } from "@/hooks/use-auth";

type Item = { id: string; type: string; title: string; priority: string; status: string; due_at: string | null; created_at: string; subject_type: string | null; owner_id: string | null };
const TYPES = ["", "trial_approval", "duplicate_review", "booking_confirmation", "payment_reconciliation", "access_failure", "access_manual_step", "trial_expiring", "follow_up", "other"];
const STATUSES = ["open", "in_progress", "done", "dismissed", "all"];
const where = (t: Item) => (t.type.startsWith("trial") ? "/ttc/trials" : t.type.startsWith("booking") ? "/ttc/bookings" : t.type.startsWith("payment") ? "/ttc/payments" : t.type.startsWith("access") ? "/ttc/trials" : t.type === "duplicate_review" ? "/ttc/people" : null);

export default function ActionQueue() {
  const { accountRole, user } = useAuth(); const canWrite = accountRole !== "viewer";
  const [status, setStatus] = useState("open"); const [type, setType] = useState(""); const [mine, setMine] = useState(false); const [offset, setOffset] = useState(0);
  const q = useTtc<Item[]>(`/action-queue?limit=25&offset=${offset}&status=${status}${type ? `&type=${type}` : ""}${mine ? "&mine=1" : ""}`);
  const a = useAction();
  const patch = async (id: string, body: object) => { if (await a.run(() => ttcFetch(`/action-queue/${id}`, { method: "PATCH", body }), "Updated")) q.reload(); };
  return (
    <>
      <PageHead title="Action Queue" sub="Work that needs a person">
        <select aria-label="Status" className="ttc-input !w-36" value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}>{STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}</select>
        <select aria-label="Type" className="ttc-input !w-48" value={type} onChange={(e) => { setType(e.target.value); setOffset(0); }}>{TYPES.map((s) => <option key={s} value={s}>{s ? s.replace(/_/g, " ") : "All types"}</option>)}</select>
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={mine} onChange={(e) => { setMine(e.target.checked); setOffset(0); }} />Assigned to me</label>
      </PageHead>
      <Toast msg={a.msg} />
      {q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : q.loading && !q.data ? <Skeleton /> : !q.data?.length ? <Empty title="Nothing to do" hint="Approvals, duplicates, access steps and payment reconciliation land here." /> : (
        <>
          <Table head={["Task", "Type", "Priority", "Status", "Created", "Actions"]}>
            {q.data.map((t) => {
              const link = where(t);
              return (
                <tr key={t.id}>
                  <td className="ttc-td font-medium">{link ? <Link href={link} className="hover:underline">{t.title}</Link> : t.title}</td>
                  <td className="ttc-td text-xs">{t.type.replace(/_/g, " ")}</td>
                  <td className="ttc-td"><Badge status={t.priority} tone={t.priority === "urgent" || t.priority === "high" ? "bad" : "mute"} /></td>
                  <td className="ttc-td"><Badge status={t.status} /></td>
                  <td className="ttc-td">{fmtDate(t.created_at)}</td>
                  <td className="ttc-td"><div className="flex flex-wrap gap-1">
                    {canWrite && (t.status === "open" || t.status === "in_progress") && <>
                      {!t.owner_id && user && <button className="ttc-btn sm" disabled={a.busy} onClick={() => patch(t.id, { owner_id: user.id, status: "in_progress" })}>Take</button>}
                      <button className="ttc-btn sm primary" disabled={a.busy} onClick={() => patch(t.id, { status: "done" })}>Done</button>
                      <button className="ttc-btn sm" disabled={a.busy} onClick={() => patch(t.id, { status: "dismissed" })}>Dismiss</button></>}
                  </div></td>
                </tr>);
            })}
          </Table>
          <Pager page={q.page} onChange={setOffset} />
        </>)}
    </>
  );
}
