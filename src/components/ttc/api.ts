"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export type Page = { limit: number; offset: number; total: number };
export class ApiError extends Error {
  constructor(public code: string, message: string, public status: number) { super(message); }
}

/** Call an existing /api/ttc/* route. Throws ApiError on any non-2xx (never fakes success). */
export async function ttcFetch<T = unknown>(path: string, init?: { method?: string; body?: unknown }): Promise<{ data: T; page?: Page }> {
  const res = await fetch(`/api/ttc${path}`, {
    method: init?.method ?? "GET",
    headers: init?.body !== undefined ? { "content-type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(json?.error?.code ?? "error", json?.error?.message ?? `Request failed (${res.status})`, res.status);
  return json as { data: T; page?: Page };
}

/** GET hook with loading/error/reload. `path === null` skips fetching. */
export function useTtc<T>(path: string | null) {
  const [state, setState] = useState<{ key?: string | null; data?: T; page?: Page; error?: ApiError }>({});
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    ttcFetch<T>(path)
      .then((r) => live && setState({ key: path, data: r.data, page: r.page }))
      .catch((e) => live && setState({ key: path, error: e as ApiError }));
    return () => { live = false; };
  }, [path, tick]);
  const fresh = state.key === path;
  return {
    data: fresh ? state.data : undefined, page: fresh ? state.page : undefined, error: fresh ? state.error : undefined,
    loading: !!path && !fresh, reload: useCallback(async () => setTick((n) => n + 1), []),
  };
}

/** Mutation helper with duplicate-submit protection and message feedback. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const inflight = useRef(false);
  const run = useCallback(async (fn: () => Promise<unknown>, okText: string) => {
    if (inflight.current) return false;
    inflight.current = true; setBusy(true); setMsg(null);
    try { await fn(); setMsg({ ok: true, text: okText }); return true; }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); return false; }
    finally { inflight.current = false; setBusy(false); }
  }, []);
  return { busy, msg, run, clear: () => setMsg(null) };
}

/** Account timezone from TTC settings (falls back to Asia/Kolkata, the Phase 3 default). */
export function useTz() {
  const { data } = useTtc<{ timezone?: string } | null>("/settings");
  return data?.timezone ?? "Asia/Kolkata";
}

/** Date range handed over by a dashboard KPI card (?from=&to= ISO instants). Read once on first render. */
export function urlRange(): { from: string; to: string } | null {
  if (typeof window === "undefined") return null;
  const sp = new URLSearchParams(window.location.search); const from = sp.get("from"), to = sp.get("to");
  return from && to && !Number.isNaN(Date.parse(from)) && !Number.isNaN(Date.parse(to)) ? { from, to } : null;
}
