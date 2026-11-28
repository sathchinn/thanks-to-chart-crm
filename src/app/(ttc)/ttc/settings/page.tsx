"use client";
import { useState } from "react";
import { ttcFetch, useAction, useTtc } from "@/components/ttc/api";
import { Badge, Card, Empty, ErrorBox, PageHead, Skeleton, Toast } from "@/components/ttc/ui";
import { useAuth } from "@/hooks/use-auth";
import { MembersTab } from "@/components/settings/members-tab";
import { WhatsAppConfig } from "@/components/settings/whatsapp-config";
import { TemplateManager } from "@/components/settings/template-manager";
import { QuickRepliesManager } from "@/components/settings/quick-replies-manager";
import { FieldsAndTagsPanel } from "@/components/settings/fields-and-tags-panel";
import { InboxSettings } from "@/components/settings/inbox-settings";
import { DealsSettings } from "@/components/settings/deals-settings";
import { ApiKeysSettings } from "@/components/settings/api-keys-settings";

type S = { trial_days: number; trial_reminder_days: number; trial_auto_approve: boolean; timezone: string; min_notice_minutes: number; max_days_ahead: number; payments_enabled: boolean; payment_mode: string };
type Cfg = { types: { key: string; name: string; duration_minutes: number; buffer_minutes: number; active: boolean }[]; business_hours: { id: string; weekday: number; start_time: string; end_time: string }[]; exceptions: { id: string; on_date: string }[] };
const TABS = ["Business", "Booking", "Payments", "Team", "WhatsApp", "Templates", "Message Library", "Fields & Tags", "Inbox", "Deals", "API Keys"] as const;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function Row({ label, children }: { label: string; children: React.ReactNode }) { return <label className="mb-3 block text-[13px]"><span className="mb-1 block font-medium">{label}</span>{children}</label>; }

function Form({ keys, admin, section }: { keys: (keyof S)[]; admin: boolean; section: "business" | "payments" | "booking" }) {
  const q = useTtc<S | null>("/settings"); const a = useAction(); const [v, setV] = useState<Partial<S>>({});
  if (q.loading) return <Skeleton />; if (q.error) return <ErrorBox error={q.error} onRetry={q.reload} />;
  if (!q.data) return <Empty title="No TTC settings yet" hint="Defaults are created on first save by an admin." />;
  const cur = { ...q.data, ...v } as S;
  const dirty = keys.filter((k) => k in v && v[k] !== q.data![k]);
  const num = (k: keyof S, label: string) => <Row label={label}><input type="number" className="ttc-input !w-40" disabled={!admin} value={(cur[k] as number) ?? ""} onChange={(e) => setV({ ...v, [k]: e.target.value === "" ? undefined : Number(e.target.value) })} /></Row>;
  const bool = (k: keyof S, label: string) => <Row label={label}><input type="checkbox" disabled={!admin} checked={!!cur[k]} onChange={(e) => setV({ ...v, [k]: e.target.checked })} /></Row>;
  return (
    <form onSubmit={async (e) => { e.preventDefault(); const body = Object.fromEntries(dirty.map((k) => [k, v[k]])); if (await a.run(() => ttcFetch("/settings", { method: "PUT", body }), "Saved")) { setV({}); q.reload(); } }}>
      {section === "business" && <>{num("trial_days", "Trial length (days)")}{num("trial_reminder_days", "Trial reminder (days before expiry)")}{bool("trial_auto_approve", "Auto-approve trials")}<Row label="Timezone"><input className="ttc-input !w-64" disabled={!admin} value={cur.timezone ?? ""} onChange={(e) => setV({ ...v, timezone: e.target.value })} /></Row></>}
      {section === "booking" && <>{num("min_notice_minutes", "Minimum notice (minutes)")}{num("max_days_ahead", "Bookable days ahead")}</>}
      {section === "payments" && <>{bool("payments_enabled", "Payments enabled")}<p className="mb-3 text-xs text-[var(--t-muted)]">Mode: <Badge status={q.data.payment_mode} tone="warn" /> — live mode cannot be selected (database constraint). Provider keys are server-side env vars and never shown here.</p></>}
      {admin ? <button className="ttc-btn primary" disabled={a.busy || !dirty.length}>Save</button> : <p className="text-xs text-[var(--t-muted)]">Read-only — admin role required to edit.</p>}
      <div className="mt-2"><Toast msg={a.msg} /></div>
    </form>
  );
}

function Booking({ admin }: { admin: boolean }) {
  const c = useTtc<Cfg>("/bookings/types");
  return (
    <div className="space-y-4">
      <Card title="Booking rules"><Form keys={["min_notice_minutes", "max_days_ahead"]} admin={admin} section="booking" /></Card>
      <Card title="Booking types">{c.loading ? <Skeleton rows={2} /> : c.error ? <ErrorBox error={c.error} onRetry={c.reload} /> : !c.data?.types?.length ? <Empty title="No booking types" /> : c.data.types.map((t) => <p key={t.key} className="py-1 text-sm">{t.name} · {t.duration_minutes}m + {t.buffer_minutes}m buffer {t.active ? "" : <Badge status="inactive" />}</p>)}</Card>
      <Card title="Business hours">{c.data?.business_hours?.length ? c.data.business_hours.map((h) => <p key={h.id} className="py-0.5 text-sm">{DAYS[h.weekday]} {h.start_time}–{h.end_time}</p>) : <Empty title="No business hours set" />}</Card>
    </div>
  );
}

export default function Settings() {
  const { accountRole } = useAuth(); const admin = accountRole === "admin" || accountRole === "owner";
  const [tab, setTab] = useState<(typeof TABS)[number]>("Business");
  return (
    <>
      <PageHead title="Settings"><span className="text-xs text-[var(--t-muted)]">Role: {accountRole}</span></PageHead>
      <div role="tablist" className="mb-5 flex flex-wrap gap-2">{TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} className={`ttc-btn ${tab === t ? "primary" : ""}`} onClick={() => setTab(t)}>{t}</button>)}</div>
      {tab === "Business" && <Card title="Business settings"><Form keys={["trial_days", "trial_reminder_days", "trial_auto_approve", "timezone"]} admin={admin} section="business" /></Card>}
      {tab === "Booking" && <Booking admin={admin} />}
      {tab === "Payments" && <Card title="Payment configuration"><Form keys={["payments_enabled"]} admin={admin} section="payments" /></Card>}
      {tab === "Team" && <MembersTab />}
      {tab === "WhatsApp" && <WhatsAppConfig />}
      {tab === "Templates" && <TemplateManager />}
      {tab === "Message Library" && <QuickRepliesManager />}
      {tab === "Fields & Tags" && <FieldsAndTagsPanel />}
      {tab === "Inbox" && <InboxSettings />}
      {tab === "Deals" && <DealsSettings />}
      {tab === "API Keys" && <ApiKeysSettings />}
    </>
  );
}
