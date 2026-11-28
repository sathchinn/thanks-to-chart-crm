"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { emptyFlow, fromServer, toPayload, validate, type Action, type Cond, type Trigger, type VisualFlow } from "@/lib/ttc/visual-flow";
import { useAuth } from "@/hooks/use-auth";

// Figma "Automations / Visual Builder" (7:614). Blocks | drag-and-connect canvas | inspector, backed by the existing automations engine.
type Sel = "trigger" | "cond" | "yes" | "no";
type Tpl = { name: string; language: string };
const TRIGGERS: [Trigger, string][] = [["new_message_received", "Any new message"], ["first_inbound_message", "First message from a customer"], ["keyword_match", "Keyword match"], ["new_contact_created", "New contact created"]];
const field = "ttc-input !py-2 text-xs";
const defaultAction = (t: "wait" | "send_template"): Action => (t === "wait" ? { type: "wait", amount: 1, unit: "hours" } : { type: "send_template", template_name: "", language: "en_US" });
const label = (a: Action | null, empty: string) => (!a ? empty : a.type === "wait" ? `Wait ${a.amount} ${a.unit}` : a.type === "send_template" ? (a.template_name ? `Template: ${a.template_name}` : "Select template") : a.text ? "Send message" : "Enter message");

function Port() { return <span aria-hidden className="absolute left-1/2 z-10 h-[10px] w-[10px] -translate-x-1/2 rounded-full border-2 border-[#3939e8] bg-white" />; }
function Block({ n, title, sub, on, onClick, className = "", onDrop }: { n: number; title: string; sub: string; on: boolean; onClick: () => void; className?: string; onDrop?: (t: string) => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      onDragOver={(e) => onDrop && e.preventDefault()} onDrop={(e) => { if (onDrop) { e.preventDefault(); onDrop(e.dataTransfer.getData("text/plain")); } }}
      className={`relative w-full rounded-2xl border bg-white p-5 text-left ${on ? "border-[#3939e8] ring-2 ring-[#3939e8]/20" : "border-[#e5eaf3]"} ${className}`}>
      <p className="text-[13px] font-semibold text-[var(--t-ink)]">{n}  {title}</p>
      <p className="mt-2 text-[11px] text-[var(--t-muted)]">{sub}</p>
    </button>
  );
}

export function VisualBuilder() {
  const { accountRole } = useAuth(); const canWrite = accountRole !== "viewer";
  const [f, setF] = useState<VisualFlow>(emptyFlow()); const [sel, setSel] = useState<Sel>("trigger"); const [id, setId] = useState<string | null>(null);
  const [active, setActive] = useState(false); const [dirty, setDirty] = useState(false); const [busy, setBusy] = useState(false);
  const [tpls, setTpls] = useState<Tpl[]>([]); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null); const [problems, setProblems] = useState<string[]>([]);
  const [unsupported, setUnsupported] = useState(false);
  const patch = (p: Partial<VisualFlow>) => { setF((x) => ({ ...x, ...p })); setDirty(true); setMsg(null); };

  useEffect(() => {
    void createClient().from("message_templates").select("name, language").eq("status", "APPROVED").order("name").then(({ data }) => setTpls((data as Tpl[]) ?? []));
    const qid = new URLSearchParams(window.location.search).get("id");
    if (!qid || !/^[0-9a-f-]{36}$/i.test(qid)) return;
    void fetch(`/api/automations/${qid}`).then((r) => r.json()).then((j) => {
      const flow = j.automation ? fromServer(j.automation, j.steps) : null;
      if (!flow) { setUnsupported(true); return; }
      setF(flow); setId(qid); setActive(!!j.automation.is_active);
    }).catch(() => setMsg({ ok: false, text: "Could not load the workflow" }));
  }, []);
  useEffect(() => { if (!dirty) return; const w = (e: BeforeUnloadEvent) => e.preventDefault(); window.addEventListener("beforeunload", w); return () => window.removeEventListener("beforeunload", w); }, [dirty]);

  const lane = (l: "yes" | "no") => f[l];
  const setLane = (l: "yes" | "no", a: Action | null) => patch(l === "yes" ? { yes: a } : { no: a });
  const drop = (l: "yes" | "no", t: string) => { if (t === "wait" || t === "send_template") { setLane(l, defaultAction(t)); setSel(l); } };
  const addBlock = (t: string) => {
    if (t === "trigger") setSel("trigger");
    else if (t === "cond" || t === "branch") { if (!f.cond) patch({ cond: { subject: "message_content", operand: "", value: "" } }); setSel("cond"); }
    else { const l = sel === "no" && f.cond ? "no" : "yes"; setLane(l, defaultAction(t as "wait" | "send_template")); setSel(l); }
  };

  const save = async (activate: boolean) => {
    const issues = validate(f); setProblems(issues);
    if (issues.length) { setMsg({ ok: false, text: "Fix the highlighted problems first." }); return false; }
    setBusy(true);
    try {
      const res = await fetch(id ? `/api/automations/${id}` : "/api/automations", { method: id ? "PATCH" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(toPayload(f, activate)) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ ok: false, text: j?.issues?.[0]?.message ?? j?.error ?? "Save failed" }); return false; }
      if (!id && j.automation?.id) { setId(j.automation.id); window.history.replaceState(null, "", `/ttc/flow-builder?id=${j.automation.id}`); }
      setActive(activate); setDirty(false); setMsg({ ok: true, text: activate ? "Workflow activated" : "Saved as draft" }); return true;
    } finally { setBusy(false); }
  };
  const test = () => { const p = validate(f); setProblems(p); setMsg(p.length ? { ok: false, text: "Test failed: configure required fields." } : { ok: true, text: "Valid. Test passed — no messages were sent and the workflow was not activated." }); };

  const c = f.cond; const setC = (p: Partial<Cond>) => patch({ cond: { ...(c as Cond), ...p } });
  const act = (l: "yes" | "no") => {
    const a = lane(l); const title = c ? (l === "yes" ? "Yes branch" : "No branch") : "Action";
    return (
      <div className="space-y-3">
        <p className="text-[17px] font-semibold">{title}</p>
        <select aria-label="Action type" className={field} value={a?.type ?? ""} onChange={(e) => setLane(l, e.target.value ? (e.target.value === "send_message" ? { type: "send_message", text: "" } : defaultAction(e.target.value as "wait" | "send_template")) : null)}>
          <option value="">No action</option><option value="wait">Delay</option><option value="send_template">WhatsApp template</option><option value="send_message">WhatsApp text (24h window)</option>
        </select>
        {a?.type === "wait" && <div className="flex gap-2"><input aria-label="Delay amount" type="number" min={1} className={`${field} w-24`} value={a.amount} onChange={(e) => setLane(l, { ...a, amount: Number(e.target.value) })} /><select aria-label="Delay unit" className={field} value={a.unit} onChange={(e) => setLane(l, { ...a, unit: e.target.value as "hours" })}><option>minutes</option><option>hours</option><option>days</option></select></div>}
        {a?.type === "send_template" && <select aria-label="Template" className={field} value={a.template_name ? `${a.template_name}|${a.language}` : ""} onChange={(e) => { const [n, lg] = e.target.value.split("|"); setLane(l, { type: "send_template", template_name: n ?? "", language: lg || "en_US" }); }}><option value="">Select approved template…</option>{tpls.map((t) => <option key={t.name + t.language} value={`${t.name}|${t.language}`}>{t.name} ({t.language})</option>)}</select>}
        {a?.type === "send_message" && <textarea aria-label="Message text" className={`${field} min-h-[90px]`} maxLength={1000} value={a.text} onChange={(e) => setLane(l, { ...a, text: e.target.value })} />}
        {a && <button type="button" className="ttc-btn sm" onClick={() => setLane(l, null)}>Remove action</button>}
        <p className="text-[11px] text-[var(--t-muted)]">Sends use the central WhatsApp transport: opt-outs, the 24-hour window and approved-template rules are enforced.</p>
      </div>
    );
  };

  if (unsupported) return <div className="ttc-card p-6 text-sm"><p className="mb-3 font-semibold">This automation uses blocks the Visual Builder does not show.</p><Link className="ttc-btn primary" href="/ttc/automation-builder">Open in Automation Builder</Link></div>;
  return (
    <>
      <div className="mb-5 flex flex-wrap items-end gap-3"><h1 className="text-[28px] font-bold tracking-tight">Visual Builder</h1><span className="pb-1 text-xs text-[var(--t-muted)]">Thanks To Chart</span></div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Link href="/ttc/flows" className="ttc-btn">Sequences</Link>
        <Link href="/ttc/automation-builder" className="ttc-btn">Execution Logs</Link>
        <span className="text-xs text-[var(--t-muted)]">{id ? "Saved workflow" : "Unsaved workflow"} · {active ? "Active" : "Not active"}{dirty ? " · unsaved changes" : ""}</span>
        <span className="ml-auto flex gap-2">
          <button className="ttc-btn" onClick={test}>Test workflow</button>
          {canWrite && <button className="ttc-btn" disabled={busy} onClick={() => void save(false)}>Save draft</button>}
          {canWrite && <button className="ttc-btn primary" disabled={busy} onClick={() => void save(true)}>{active ? "Update" : "Activate"}</button>}
        </span>
      </div>
      {msg && <p role="status" className={`mb-3 rounded-xl p-3 text-xs ${msg.ok ? "bg-emerald-50" : "bg-rose-50"}`}>{msg.text}</p>}
      <div className="grid gap-4 xl:grid-cols-[190px_minmax(0,1fr)_326px]">
        <section aria-label="Workflow blocks" className="ttc-card space-y-3 p-5">
          <p className="text-[10px] font-semibold text-[var(--t-muted)]">BUILD</p>
          {([["trigger", "Trigger"], ["cond", "Condition"], ["branch", "Branch"], ["wait", "Delay"], ["send_template", "WhatsApp action"]] as const).map(([k, l]) => (
            <button key={k} type="button" draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", k)} onClick={() => addBlock(k)} className="ttc-btn w-full cursor-grab justify-start">{l}</button>))}
          <p className="text-xs text-[var(--t-muted)]">Click a block to add it, or drag Delay / WhatsApp action onto a branch. Select a block on the canvas to configure it.</p>
          <p className="text-xs font-semibold">Validation</p>
          {problems.length ? <ul className="list-disc space-y-1 pl-4 text-[11px] text-[var(--t-bad)]">{problems.map((p) => <li key={p}>{p}</li>)}</ul> : <p className="text-[11px] text-[var(--t-muted)]">Configure required fields before testing or activation.</p>}
        </section>
        <section aria-label="Drag-and-connect canvas" className="min-h-[560px] overflow-x-auto rounded-2xl bg-[#edf0f8] p-6">
          <div className="mx-auto flex w-[240px] flex-col items-center">
            <Block n={1} title="Trigger" sub={TRIGGERS.find((t) => t[0] === f.trigger)![1]} on={sel === "trigger"} onClick={() => setSel("trigger")} />
            {c && <><div className="relative h-[38px] w-[2px] bg-[#969fd1]"><Port /></div>
              <Block n={2} title="Condition" sub={c.value || c.operand ? `${c.subject.replace("_", " ")}: ${c.value || c.operand}` : "Select a field and rule"} on={sel === "cond"} onClick={() => setSel("cond")} /></>}
          </div>
          <div className="mx-auto mt-0 w-full max-w-[620px]">
            {c ? <>
              <div className="relative mx-auto h-[33px] w-[2px] bg-[#969fd1]" />
              <div className="mx-auto h-[2px] w-[322px] max-w-[70%] bg-[#969fd1]" />
              <div className="grid grid-cols-2 gap-6">
                {(["yes", "no"] as const).map((l) => (
                  <div key={l} className="flex flex-col items-center"><div className="h-[28px] w-[2px] bg-[#969fd1]" />
                    <Block n={l === "yes" ? 3 : 4} title={lane(l)?.type === "wait" ? "Delay" : lane(l)?.type ? "WhatsApp action" : l === "yes" ? "Yes branch" : "No branch"} sub={`${l.toUpperCase()} · ${label(lane(l), "Drop or add an action")}`} on={sel === l} onClick={() => setSel(l)} onDrop={(t) => drop(l, t)} />
                  </div>))}
              </div></> : (
              <div className="mx-auto flex w-[240px] flex-col items-center"><div className="h-[38px] w-[2px] bg-[#969fd1]" />
                <Block n={2} title={f.yes?.type === "wait" ? "Delay" : f.yes ? "WhatsApp action" : "Action"} sub={label(f.yes, "Drop or add an action")} on={sel === "yes"} onClick={() => setSel("yes")} onDrop={(t) => drop("yes", t)} /></div>)}
          </div>
          <p className="mt-8 text-[10px] text-[var(--t-muted)]">{id ? "SAVED CANVAS" : "DRAFT CANVAS · No automation has been created"}</p>
        </section>
        <section aria-label="Block inspector" className="ttc-card space-y-3 p-5 text-xs">
          {sel === "trigger" && <>
            <p className="text-[17px] font-semibold">Trigger settings</p>
            <label className="block text-[11px] font-medium text-[var(--t-muted)]">Event</label>
            <select aria-label="Trigger" className={field} value={f.trigger} onChange={(e) => patch({ trigger: e.target.value as Trigger })}>{TRIGGERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            {f.trigger === "keyword_match" && <><label className="block text-[11px] font-medium text-[var(--t-muted)]">Keywords (comma separated)</label><input aria-label="Keywords" className={field} value={f.keywords} onChange={(e) => patch({ keywords: e.target.value })} /></>}
            <label className="block text-[11px] font-medium text-[var(--t-muted)]">Workflow name</label>
            <input aria-label="Workflow name" className={field} maxLength={120} placeholder="Untitled workflow" value={f.name} onChange={(e) => patch({ name: e.target.value })} />
          </>}
          {sel === "cond" && c && <>
            <p className="text-[17px] font-semibold">Condition settings</p>
            <label className="block text-[11px] font-medium text-[var(--t-muted)]">Field</label>
            <select aria-label="Condition field" className={field} value={c.subject} onChange={(e) => setC({ subject: e.target.value as Cond["subject"], operand: "", value: "" })}><option value="message_content">Message contains</option><option value="contact_field">Customer field equals</option><option value="tag_presence">Customer has tag (id)</option></select>
            {c.subject !== "message_content" && <><label className="block text-[11px] font-medium text-[var(--t-muted)]">{c.subject === "tag_presence" ? "Tag id" : "Field (name, phone, email, company)"}</label><input aria-label="Operand" className={field} value={c.operand} onChange={(e) => setC({ operand: e.target.value })} /></>}
            {c.subject !== "tag_presence" && <><label className="block text-[11px] font-medium text-[var(--t-muted)]">Value</label><input aria-label="Value" className={field} value={c.value} onChange={(e) => setC({ value: e.target.value })} /></>}
            <p className="text-[13px] font-semibold">Branches</p><p className="text-[var(--t-muted)]">Yes → {label(f.yes, "no action")}<br />No → {label(f.no, "no action")}</p>
            <p className="text-[13px] font-semibold">Error handling</p><p className="text-[var(--t-muted)]">On failure: stop and record the error in the execution log.</p>
            <button type="button" className="ttc-btn sm" onClick={() => { patch({ cond: null, no: null }); setSel("trigger"); }}>Remove condition</button>
          </>}
          {(sel === "yes" || sel === "no") && act(sel)}
          <p className="text-[11px] text-[var(--t-muted)]">Testing does not activate the workflow. Review execution logs before going live.</p>
        </section>
      </div>
    </>
  );
}
