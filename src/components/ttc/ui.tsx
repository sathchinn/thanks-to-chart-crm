"use client";
import type { ReactNode } from "react";
import type { ApiError, Page } from "./api";

export function PageHead({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end gap-3">
      <h1 className="text-[28px] font-bold leading-tight tracking-tight">{title}</h1>
      <span className="pb-1 text-xs text-[var(--t-muted)]">{sub ?? "Thanks To Chart"}</span>
      <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}
export function Card({ title, children, className = "" }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`ttc-card p-5 ${className}`}>
      {title && <h2 className="mb-3 text-base font-semibold">{title}</h2>}
      {children}
    </section>
  );
}
const TONES: Record<string, string> = {
  good: "bg-emerald-50 text-[var(--t-good)]", warn: "bg-amber-50 text-[var(--t-warn)]",
  bad: "bg-rose-50 text-[var(--t-bad)]", info: "bg-[var(--t-soft)] text-[var(--t-primary)]", mute: "bg-[var(--t-field)] text-[var(--t-muted)]",
};
const STATUS_TONE: Record<string, string> = {
  active: "good", approved: "info", confirmed: "good", completed: "good", paid: "good", resolved: "good", done: "good",
  pending: "warn", under_review: "warn", created: "mute", open: "warn", in_progress: "info", partially_refunded: "warn", pending_grant: "warn",
  rejected: "bad", revoked: "bad", failed: "bad", cancelled: "mute", expired: "mute", no_show: "bad", refunded: "mute", dismissed: "mute",
};
export function Badge({ status, tone }: { status: string; tone?: keyof typeof TONES }) {
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${TONES[tone ?? STATUS_TONE[status] ?? "mute"]}`}>{status.replace(/_/g, " ")}</span>;
}
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return <div className="space-y-2" aria-busy="true">{Array.from({ length: rows }, (_, i) => <div key={i} className="h-9 animate-pulse rounded-lg bg-[var(--t-field)]" />)}</div>;
}
export function Empty({ title, hint }: { title: string; hint?: string }) {
  return <div className="rounded-xl bg-[var(--t-panel)] p-6 text-center"><p className="font-semibold">{title}</p>{hint && <p className="mt-1 text-xs text-[var(--t-muted)]">{hint}</p>}</div>;
}
export function ErrorBox({ error, onRetry }: { error: ApiError; onRetry?: () => void }) {
  const text = error.status === 403 ? "You don't have permission to view this." : error.status === 401 ? "Session expired — sign in again." : error.message;
  return (
    <div role="alert" className="flex items-center gap-3 rounded-xl bg-rose-50 p-4 text-sm text-[var(--t-bad)]">
      <span>{text}</span>{onRetry && error.status !== 403 && <button className="ttc-btn sm ml-auto" onClick={onRetry}>Retry</button>}
    </div>
  );
}
export function Unavailable({ what, why }: { what: string; why: string }) {
  return <div className="rounded-xl border border-dashed border-[var(--t-line)] p-4 text-sm"><p className="font-semibold">{what} — unavailable</p><p className="mt-1 text-xs text-[var(--t-muted)]">{why}</p></div>;
}
export function Toast({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null;
  return <p role="status" className={`text-xs font-medium ${msg.ok ? "text-[var(--t-good)]" : "text-[var(--t-bad)]"}`}>{msg.text}</p>;
}
export function Pager({ page, onChange }: { page?: Page; onChange: (offset: number) => void }) {
  if (!page || page.total <= page.limit) return null;
  const to = Math.min(page.offset + page.limit, page.total);
  return (
    <div className="mt-3 flex items-center gap-2 text-xs text-[var(--t-muted)]">
      <span>{page.offset + 1}–{to} of {page.total}</span>
      <button className="ttc-btn sm ml-auto" disabled={page.offset === 0} onClick={() => onChange(Math.max(0, page.offset - page.limit))}>Previous</button>
      <button className="ttc-btn sm" disabled={to >= page.total} onClick={() => onChange(page.offset + page.limit)}>Next</button>
    </div>
  );
}
export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="ttc-card overflow-x-auto"><table className="w-full border-collapse"><thead><tr>{head.map((h) => <th key={h} className="ttc-th">{h}</th>)}</tr></thead><tbody>{children}</tbody></table></div>
  );
}
export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#1e2a52]/30" onClick={onClose}>
      <aside role="dialog" aria-label={title} className="h-full w-full max-w-[520px] overflow-y-auto bg-white p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center"><h2 className="text-lg font-bold">{title}</h2><button className="ttc-btn sm ml-auto" onClick={onClose}>Close</button></div>
        {children}
      </aside>
    </div>
  );
}
export const fmtDate = (iso?: string | null, tz?: string) =>
  iso ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: tz }).format(new Date(iso)) : "—";
export const fmtMoney = (minor: number, cur: string) => new Intl.NumberFormat("en-IN", { style: "currency", currency: cur }).format(minor / 100);

/** Shows the dashboard range a page was opened with, in Asia/Kolkata, with a way to clear it. */
export function RangeBanner({ range, onClear }: { range: { from: string; to: string } | null; onClear: () => void }) {
  if (!range) return null;
  const f = (iso: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }).format(new Date(iso));
  const last = new Date(new Date(range.to).getTime() - 1);
  return <p className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-[var(--t-soft)] p-3 text-xs">Dashboard range: <b>{f(range.from) === f(last.toISOString()) ? f(range.from) : `${f(range.from)} – ${f(last.toISOString())}`}</b> (IST)<button className="ttc-btn sm" onClick={onClear}>Clear range</button></p>;
}
