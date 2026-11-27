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
  const [state, setState] = useState<{ data?: T; page?: Page; error?: ApiError; loading: boolean }>({ loading: !!path });
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    try {
      const r = await ttcFetch<T>(path);
      if (n === seq.current) setState({ data: r.data, page: r.page, loading: false });
    } catch (e) {
      if (n === seq.current) setState({ error: e as ApiError, loading: false });
    }
  }, [path]);
  useEffect(() => { void load(); }, [load]);
  return { ...state, reload: load };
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
