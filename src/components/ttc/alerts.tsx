"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useUnreadNotifications } from "@/hooks/use-unread-notifications";
import { createClient } from "@/lib/supabase/client";
import { getNotificationPermission, readBrowserNotifyPref, writeBrowserNotifyPref } from "@/lib/notifications/browser-notify";

const SOUND_KEY = "ttc:alert-sound";
type Row = { id: string; type: string; title: string; body: string | null; account_id: string };

function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const c = new Ctx(), o = c.createOscillator(), g = c.createGain();
    o.frequency.value = 880; g.gain.setValueAtTime(0.08, c.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.25);
    o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + 0.25); o.onended = () => void c.close();
  } catch { /* audio blocked until user gesture — alert still shows */ }
}

/** Header bell: unread count, realtime new-customer / trial alerts with optional sound + browser notification. De-duplicated by notification id. */
export function AlertBell() {
  const { user, accountId } = useAuth();
  const unread = useUnreadNotifications();
  const seen = useRef(new Set<string>());
  const [toast, setToast] = useState<Row | null>(null);
  const [sound, setSound] = useState(() => typeof window !== "undefined" && localStorage.getItem(SOUND_KEY) === "1");
  const [desk, setDesk] = useState(() => typeof window !== "undefined" && readBrowserNotifyPref() && getNotificationPermission() === "granted");

  useEffect(() => {
    if (!user?.id || !accountId) return;
    const sb = createClient();
    const ch = sb.channel(`ttc-alerts:${user.id}`).on("postgres_changes",
      { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${user.id}` },
      (p) => {
        const n = p.new as Row;
        if (n.account_id !== accountId || n.type === "conversation_assigned" || seen.current.has(n.id)) return; // dedupe
        seen.current.add(n.id);
        setToast(n);
        if (localStorage.getItem(SOUND_KEY) === "1") beep();
        if (readBrowserNotifyPref() && getNotificationPermission() === "granted" && document.visibilityState !== "visible") {
          try { new Notification(n.title, { body: n.body ?? undefined, tag: n.id }); } catch { /* unsupported */ }
        }
      }).subscribe();
    return () => { void sb.removeChannel(ch); };
  }, [user?.id, accountId]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 6000); return () => clearTimeout(t); }, [toast]);

  const toggleSound = useCallback(() => { const v = !sound; localStorage.setItem(SOUND_KEY, v ? "1" : "0"); setSound(v); if (v) beep(); }, [sound]);
  const toggleDesk = useCallback(async () => {
    if (desk) { writeBrowserNotifyPref(false); setDesk(false); return; }
    const perm = getNotificationPermission() === "granted" ? "granted" : await Notification.requestPermission().catch(() => "denied");
    if (perm === "granted") { writeBrowserNotifyPref(true); setDesk(true); }
  }, [desk]);

  return (
    <div className="relative flex items-center gap-2">
      <button className="ttc-btn sm" aria-pressed={sound} title="Alert sound" onClick={toggleSound}>{sound ? "🔔 Sound on" : "🔕 Sound off"}</button>
      {typeof Notification !== "undefined" && <button className="ttc-btn sm hidden sm:inline-flex" aria-pressed={desk} title="Browser notifications" onClick={toggleDesk}>{desk ? "Desktop on" : "Desktop off"}</button>}
      <Link href="/ttc/notifications" className="ttc-btn sm" aria-label={`Notifications, ${unread} unread`}>Alerts{unread > 0 && <span className="ml-1 rounded-full bg-[var(--t-primary)] px-1.5 text-[10px] text-white">{unread > 99 ? "99+" : unread}</span>}</Link>
      {toast && (
        <div role="status" aria-live="polite" className="ttc-card absolute right-0 top-10 z-50 w-72 p-3 text-xs shadow-lg">
          <b>{toast.title}</b><p className="text-[var(--t-muted)]">{toast.body}</p>
          <Link href="/ttc/notifications" className="underline" onClick={() => setToast(null)}>View</Link>
        </div>)}
    </div>
  );
}
