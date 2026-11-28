"use client";
import { useState } from "react";
import { ttcFetch, useAction, useTtc } from "@/components/ttc/api";
import { Card, Empty, ErrorBox, PageHead, Pager, Skeleton, Toast } from "@/components/ttc/ui";
import { MEDIA_MAX_BYTES, uploadAccountMedia } from "@/lib/storage/upload-media";
import { extractVars, renderPreview } from "@/lib/message-preview";
import { useAuth } from "@/hooks/use-auth";

type Msg = { id: string; title: string; body: string; attachment_url: string | null; attachment_type: string | null; attachment_name: string | null };
const blank = { id: "", title: "", body: "", attachment_url: "", attachment_type: "", attachment_name: "" };
const kindOf = (mime: string) => (mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "document");

function Preview({ body, url, type, name }: { body: string; url: string; type: string; name: string }) {
  return (
    <div className="rounded-xl bg-[#e7f5dc] p-3 text-sm" aria-label="Message preview">
      {url && type === "image" && /* eslint-disable-next-line @next/next/no-img-element */ <img src={url} alt={name || "attachment"} className="mb-2 max-h-40 rounded-lg" />}
      {url && type !== "image" && <p className="mb-2 rounded-lg bg-white/70 p-2 text-xs">📎 {name || type}</p>}
      <p className="whitespace-pre-wrap">{renderPreview(body) || <span className="text-[var(--t-muted)]">Preview appears here</span>}</p>
      <p className="mt-1 text-[10px] text-[var(--t-muted)]">Variables use sample values. Free-form messages only deliver inside the 24-hour window; outside it use an approved Meta template.</p>
    </div>
  );
}

export default function MessageLibrary() {
  const { accountRole } = useAuth(); const canWrite = accountRole !== "viewer";
  const [search, setSearch] = useState(""); const [offset, setOffset] = useState(0); const [f, setF] = useState(blank); const [up, setUp] = useState(false);
  const q = useTtc<Msg[]>(`/message-library?limit=20&offset=${offset}${search ? `&q=${encodeURIComponent(search)}` : ""}`);
  const a = useAction();
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const body = { title: f.title, body: f.body, attachment_url: f.attachment_url || undefined, attachment_type: f.attachment_url ? f.attachment_type : undefined, attachment_name: f.attachment_name || undefined };
    if (await a.run(() => (f.id ? ttcFetch(`/message-library?id=${f.id}`, { method: "PATCH", body }) : ttcFetch("/message-library", { method: "POST", body })), "Saved")) { setF(blank); q.reload(); }
  };
  const attach = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MEDIA_MAX_BYTES) { a.run(async () => { throw new Error("File too large (max 16 MB)"); }, ""); return; }
    setUp(true);
    try { const { publicUrl } = await uploadAccountMedia("chat-media", file); setF((p) => ({ ...p, attachment_url: publicUrl, attachment_type: kindOf(file.type), attachment_name: file.name })); }
    catch (e) { a.run(async () => { throw e; }, ""); } finally { setUp(false); }
  };
  return (
    <>
      <PageHead title="Message Library" sub="Reusable messages · sent through the central WhatsApp transport">
        <input aria-label="Search messages" className="ttc-input !w-56" placeholder="Search" value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} />
      </PageHead>
      <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
        <div>
          <Toast msg={a.msg} />
          {q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : q.loading && !q.data ? <Skeleton /> : !q.data?.length ? <Empty title="No saved messages" hint="Create your first reusable message on the right." /> : (
            <>
              <ul className="space-y-3">
                {q.data.map((m) => (
                  <li key={m.id} className="ttc-card p-4 text-sm">
                    <div className="flex items-center gap-2"><b>{m.title}</b>{m.attachment_type && <span className="text-xs text-[var(--t-muted)]">📎 {m.attachment_type}</span>}
                      <span className="ml-auto flex gap-1">
                        <button className="ttc-btn sm" onClick={() => setF({ id: m.id, title: m.title, body: m.body, attachment_url: m.attachment_url ?? "", attachment_type: m.attachment_type ?? "", attachment_name: m.attachment_name ?? "" })}>Edit</button>
                        {canWrite && <button className="ttc-btn sm" disabled={a.busy} title="Make this available as a Quick Reply in the Inbox" onClick={() => a.run(() => fetch("/api/quick-replies", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: m.title, kind: "text", content_text: m.body }) }).then((r) => { if (!r.ok) throw new Error(r.status === 409 ? "Already a Quick Reply" : "Could not add to Quick Replies"); }), "Added to Inbox Quick Replies")}>Use in Inbox</button>}
                        {canWrite && <button className="ttc-btn sm danger" disabled={a.busy} onClick={() => { if (confirm(`Delete “${m.title}”?`)) a.run(() => ttcFetch(`/message-library?id=${m.id}`, { method: "DELETE" }), "Deleted").then((ok) => { if (ok) q.reload(); }); }}>Delete</button>}
                      </span></div>
                    <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-[var(--t-muted)]">{m.body}</p>
                    {extractVars(m.body).length > 0 && <p className="mt-1 text-[11px]">Variables: {extractVars(m.body).map((v) => `{{${v}}}`).join(", ")}</p>}
                  </li>))}
              </ul>
              <Pager page={q.page} onChange={setOffset} />
            </>)}
        </div>
        {canWrite ? (
          <Card title={f.id ? "Edit message" : "New message"}>
            <div className="space-y-3">
              <input aria-label="Title" className="ttc-input" placeholder="Title" maxLength={100} value={f.title} onChange={set("title")} />
              <textarea aria-label="Message body" className="ttc-input min-h-[120px]" placeholder="Hi {{name}}, …" maxLength={4096} value={f.body} onChange={set("body")} />
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="ttc-btn sm cursor-pointer">{up ? "Uploading…" : "Attach file"}<input type="file" className="sr-only" disabled={up} onChange={(e) => void attach(e.target.files?.[0])} /></label>
                {f.attachment_url && <><span>{f.attachment_name}</span><button type="button" className="ttc-btn sm" onClick={() => setF({ ...f, attachment_url: "", attachment_type: "", attachment_name: "" })}>Remove</button></>}
              </div>
              <Preview body={f.body} url={f.attachment_url} type={f.attachment_type} name={f.attachment_name} />
              <div className="flex gap-2"><button className="ttc-btn primary" disabled={a.busy || up || !f.title.trim() || !f.body.trim()} onClick={save}>{f.id ? "Save changes" : "Save message"}</button>{(f.id || f.title || f.body) && <button className="ttc-btn" onClick={() => setF(blank)}>Reset</button>}</div>
            </div>
          </Card>) : <Card title="Read-only"><p className="text-sm">Agent role required to edit messages.</p></Card>}
      </div>
    </>
  );
}
