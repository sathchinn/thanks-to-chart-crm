"use client";
import { useMemo, useState } from "react";
import { ttcFetch, useAction, useTtc } from "./api";

export type FieldDef = { key: string; label: string; type: "text" | "enum" | "date" | "number" | "uuid"; options?: readonly string[] };
type Rule = { field: string; op: string; value?: unknown; key?: string };
type Group = { op: "and" | "or"; rules: (Rule | Group)[] };
type Saved = { id: string; name: string; definition: Group; is_segment: boolean };

/** Person-level fields available on every module (resolved server-side to matching people). */
export const PERSON_FIELD_DEFS: FieldDef[] = [
  { key: "person.name", label: "Customer name", type: "text" },
  { key: "person.tag", label: "Customer tag", type: "text" },
  { key: "person.custom", label: "Custom field…", type: "text" },
];
const OPS: Record<FieldDef["type"], [string, string][]> = {
  text: [["eq", "is"], ["neq", "is not"], ["in", "is any of"], ["nin", "is none of"], ["contains", "contains"], ["is_null", "is empty"], ["not_null", "is set"]],
  enum: [["eq", "is"], ["neq", "is not"], ["in", "is any of"], ["nin", "is none of"]],
  uuid: [["eq", "is"], ["neq", "is not"]],
  number: [["eq", "="], ["gt", ">"], ["gte", "≥"], ["lt", "<"], ["lte", "≤"], ["between", "between"]],
  date: [["gte", "on/after"], ["lte", "on/before"], ["between", "between"], ["within_days", "within next N days"]],
};
const empty = (): Group => ({ op: "and", rules: [] });
const isGroup = (r: Rule | Group): r is Group => "rules" in r;
const ist = (d: string, end: boolean) => `${d}T${end ? "23:59:59.999" : "00:00:00"}+05:30`;

/** Convert the editable tree into the server's validated format. Drops incomplete rules. */
function compile(g: Group, defs: Map<string, FieldDef>): Group {
  const rules: (Rule | Group)[] = [];
  for (const r of g.rules) {
    if (isGroup(r)) { const c = compile(r, defs); if (c.rules.length) rules.push(c); continue; }
    const d = defs.get(r.field); if (!d) continue;
    const field = r.field === "person.custom" ? (r.key && /^[A-Za-z0-9_]{1,40}$/.test(r.key) ? `person.custom.${r.key}` : "") : r.field;
    if (!field) continue;
    const v = r.value;
    if (r.op === "is_null" || r.op === "not_null") { rules.push({ field, op: r.op } as Rule); continue; }
    if (r.op === "in" || r.op === "nin") {
      const arr = (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => String(x).trim()).filter(Boolean);
      if (arr.length) rules.push({ field, op: r.op, value: arr }); continue;
    }
    if (r.op === "between") {
      const [a, b] = Array.isArray(v) ? v : [];
      if (!a || !b) continue;
      rules.push({ field, op: "between", value: d.type === "date" ? [ist(String(a), false), ist(String(b), true)] : [Number(a), Number(b)] }); continue;
    }
    if (v === undefined || v === "") continue;
    if (d.type === "date" && r.op !== "within_days") rules.push({ field, op: r.op, value: ist(String(v), r.op === "lte" || r.op === "lt") });
    else if (d.type === "number" || r.op === "within_days") rules.push({ field, op: r.op, value: Number(v) });
    else rules.push({ field, op: r.op, value: String(v) });
  }
  return { op: g.op, rules };
}

function RuleRow({ r, defs, set, del }: { r: Rule; defs: FieldDef[]; set: (r: Rule) => void; del: () => void }) {
  const d = defs.find((x) => x.key === r.field) ?? defs[0]!;
  const tsel = "ttc-input !w-auto !py-1.5 text-xs";
  const val = (i?: number) => (i === undefined ? r.value : (r.value as unknown[] | undefined)?.[i]);
  const setVal = (x: unknown, i?: number) => { if (i === undefined) return set({ ...r, value: x }); const a = [...((r.value as unknown[]) ?? ["", ""])]; a[i] = x; set({ ...r, value: a }); };
  const inp = (i?: number) => d.type === "date" && r.op !== "within_days" ? <input type="date" aria-label="Date" className={tsel} value={String(val(i) ?? "")} onChange={(e) => setVal(e.target.value, i)} />
    : d.type === "number" || r.op === "within_days" ? <input type="number" aria-label="Value" className={`${tsel} w-24`} value={String(val(i) ?? "")} onChange={(e) => setVal(e.target.value, i)} />
    : d.type === "enum" && (r.op === "in" || r.op === "nin") ? (
      <span className="flex flex-wrap gap-2 text-xs">{d.options?.map((o) => { const cur = (r.value as string[]) ?? []; return <label key={o} className="flex items-center gap-1"><input type="checkbox" checked={cur.includes(o)} onChange={(e) => setVal(e.target.checked ? [...cur, o] : cur.filter((x) => x !== o))} />{o.replace("_", " ")}</label>; })}</span>)
    : d.type === "enum" ? <select aria-label="Value" className={tsel} value={String(val(i) ?? "")} onChange={(e) => setVal(e.target.value)}><option value="">Select…</option>{d.options?.map((o) => <option key={o} value={o}>{o.replace("_", " ")}</option>)}</select>
    : <input aria-label="Value" className={tsel} placeholder={r.op === "in" || r.op === "nin" ? "a, b, c" : "Search value"} value={String(val(i) ?? "")} onChange={(e) => setVal(e.target.value)} />;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Field" className={tsel} value={r.field} onChange={(e) => set({ field: e.target.value, op: OPS[defs.find((x) => x.key === e.target.value)!.type][0]![0], value: undefined })}>{defs.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
      {r.field === "person.custom" && <input aria-label="Custom field key" className={`${tsel} w-28`} placeholder="e.g. location" value={r.key ?? ""} onChange={(e) => set({ ...r, key: e.target.value })} />}
      <select aria-label="Operator" className={tsel} value={r.op} onChange={(e) => set({ ...r, op: e.target.value, value: undefined })}>{OPS[d.type].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      {r.op !== "is_null" && r.op !== "not_null" && (r.op === "between" ? <>{inp(0)}<span className="text-xs">and</span>{inp(1)}</> : inp())}
      <button type="button" className="ttc-btn sm" aria-label="Remove rule" onClick={del}>✕</button>
    </div>
  );
}

function GroupEditor({ g, defs, set, del, depth }: { g: Group; defs: FieldDef[]; set: (g: Group) => void; del?: () => void; depth: number }) {
  const upd = (i: number, x: Rule | Group) => set({ ...g, rules: g.rules.map((r, j) => (j === i ? x : r)) });
  return (
    <div className={`space-y-2 rounded-xl border border-[var(--t-line)] p-3 ${depth ? "ml-4" : ""}`}>
      <div className="flex items-center gap-2 text-xs">
        Match
        <select aria-label="Match mode" className="ttc-input !w-auto !py-1" value={g.op} onChange={(e) => set({ ...g, op: e.target.value as "and" | "or" })}><option value="and">ALL (AND)</option><option value="or">ANY (OR)</option></select>
        <button type="button" className="ttc-btn sm" onClick={() => set({ ...g, rules: [...g.rules, { field: defs[0]!.key, op: OPS[defs[0]!.type][0]![0] }] })}>+ Rule</button>
        {depth < 3 && <button type="button" className="ttc-btn sm" onClick={() => set({ ...g, rules: [...g.rules, empty()] })}>+ Group</button>}
        {del && <button type="button" className="ttc-btn sm ml-auto" onClick={del}>Remove group</button>}
      </div>
      {g.rules.map((r, i) => isGroup(r)
        ? <GroupEditor key={i} g={r} defs={defs} depth={depth + 1} set={(x) => upd(i, x)} del={() => set({ ...g, rules: g.rules.filter((_, j) => j !== i) })} />
        : <RuleRow key={i} r={r} defs={defs} set={(x) => upd(i, x)} del={() => set({ ...g, rules: g.rules.filter((_, j) => j !== i) })} />)}
      {!g.rules.length && <p className="text-xs text-[var(--t-muted)]">No conditions — showing everything.</p>}
    </div>
  );
}

/** Reusable advanced filter. `onChange` receives a query-string fragment (starts with "&" or is ""). */
export function FilterBar({ module, fields, onChange, withPerson = true }: { module: string; fields: FieldDef[]; onChange: (qs: string) => void; withPerson?: boolean }) {
  const defs = useMemo(() => (withPerson ? [...fields, ...PERSON_FIELD_DEFS] : fields), [fields, withPerson]);
  const map = useMemo(() => new Map(defs.map((d) => [d.key, d])), [defs]);
  const [open, setOpen] = useState(false);
  const [g, setG] = useState<Group>(empty());
  const [active, setActive] = useState(0);
  const [name, setName] = useState(""); const [segment, setSegment] = useState(false);
  const saved = useTtc<Saved[]>(open ? `/filters?module=${module}` : null);
  const a = useAction();
  const apply = (x: Group, seg?: string) => {
    const c = compile(x, map);
    setActive(c.rules.length + (seg ? 1 : 0));
    onChange(`${c.rules.length ? `&filter=${encodeURIComponent(JSON.stringify(c))}` : ""}${seg ? `&segment=${seg}` : ""}`);
  };
  const reset = () => { setG(empty()); setActive(0); onChange(""); };
  return (
    <div className="mb-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={`ttc-btn ${active ? "primary" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>Filters{active ? ` (${active})` : ""}</button>
        {active > 0 && <button type="button" className="ttc-btn" onClick={reset}>Clear</button>}
      </div>
      {open && (
        <div className="ttc-card mt-3 space-y-3 p-4">
          <GroupEditor g={g} defs={defs} depth={0} set={setG} />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="ttc-btn primary" onClick={() => apply(g)}>Apply</button>
            <button type="button" className="ttc-btn" onClick={reset}>Reset</button>
            <input aria-label="Save filter as" className="ttc-input !w-44" placeholder="Save as…" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
            <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={segment} onChange={(e) => setSegment(e.target.checked)} />Reusable segment</label>
            <button type="button" className="ttc-btn" disabled={a.busy || !name.trim() || !compile(g, map).rules.length}
              onClick={async () => { if (await a.run(() => ttcFetch("/filters", { method: "POST", body: { module, name: name.trim(), definition: compile(g, map), is_segment: segment } }), "Saved")) { setName(""); saved.reload(); } }}>Save</button>
            {a.msg && <span role="status" className={`text-xs ${a.msg.ok ? "" : "text-[var(--t-bad)]"}`}>{a.msg.text}</span>}
          </div>
          {!!saved.data?.length && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-[var(--t-muted)]">Saved (applied server-side):</span>
              {saved.data.map((s) => (
                <span key={s.id} className="flex items-center gap-1 rounded-full bg-[var(--t-field)] px-2 py-1">
                  <button type="button" onClick={() => { setG(empty()); setActive(s.definition.rules.length); onChange(`&segment=${s.id}`); }}>{s.name}{s.is_segment ? " ◎" : ""}</button>
                  <button type="button" aria-label={`Delete ${s.name}`} onClick={async () => { if (await a.run(() => ttcFetch(`/filters?id=${s.id}`, { method: "DELETE" }), "Deleted")) saved.reload(); }}>✕</button>
                </span>))}
            </div>)}
        </div>)}
    </div>
  );
}
