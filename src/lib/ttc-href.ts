// Pure path mapping used by useAppRouter (kept separate so it is unit-testable in plain Node).
const ROOTS: Record<string, string> = { flows: "flow-builder", automations: "automation-builder", agents: "ai" };

/** Pure mapping (unit-tested): '/flows/x' -> '/ttc/flows/x', '/flows' -> '/ttc/flow-builder'. */
export function ttcHref(href: string, inTtc: boolean): string {
  if (!inTtc || !href.startsWith("/") || href.startsWith("/ttc") || href.startsWith("/api")) return href;
  const m = /^\/(broadcasts|flows|automations|inbox|contacts|agents)(\/[^?#]*)?(.*)$/.exec(href);
  if (!m) return href;
  const [, root, rest = "", tail = ""] = m;
  return `/ttc/${rest ? root : (ROOTS[root!] ?? root)}${rest}${tail}`;
}

