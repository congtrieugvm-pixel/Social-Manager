"use client";

import { groupLabel, isInGroup, orderGroups, type PageGroup as Group } from "@/lib/page-groups";
import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, CheckCircle2, ExternalLink, Sparkles, Image as ImageIcon, Link2, Loader2, Send, Upload, Video, X, XCircle } from "lucide-react";
import { confirmDialog, notify } from "@/app/_components/notify";
import { postJson } from "@/lib/req-body";
import { uploadImage, type UploadedImage } from "@/lib/image-upload";
import { VideoPicker } from "./video-picker";

// Insight "Đăng bài": one post (text, link, photos or a video — uploaded or by URL), now or scheduled, on many
// Pages at once. Each Page posts through a saved token that manages it (server picks; a token
// without permission is skipped). Sent once per Page — an unclear failure is shown, not retried.

interface Page { id: string; name: string; tokenIds: number[] }
interface Token { id: number; label: string }
type AiLabel = { ok: true } | { ok: false; pending: boolean; error: string };
type Result = { ok: true; postId: string; via: string; scheduled: boolean; aiLabel?: AiLabel } | { ok: false; error: string };

const urlLines = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
// A video's post appears on the Page only after Facebook has fetched it: keep trying to label it for a while.
const LABEL_RETRY_MS = 30_000, LABEL_TRIES = 20, LABELS_PER_CALL = 8;
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export function PublishTab({ pages, groups, assignments, tokens }: { pages: Page[]; groups: Group[]; assignments: Record<string, number>; tokens: Token[] }) {
  const [message, setMessage] = useState("");
  const [link, setLink] = useState("");
  const [media, setMedia] = useState<"none" | "images" | "video">("none");
  const [images, setImages] = useState("");
  const [uploads, setUploads] = useState<UploadedImage[]>([]);
  const [uploading, setUploading] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [video, setVideo] = useState("");
  const [videoBusy, setVideoBusy] = useState(false);
  const [when, setWhen] = useState<"now" | "at">("now");
  const [at, setAt] = useState(() => localInput(new Date(Date.now() + 60 * 60000)));
  const [group, setGroup] = useState<number | "all" | "none">("all");
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [aiLabel, setAiLabel] = useState(false);
  const [labelling, setLabelling] = useState(false);
  const [labelTries, setLabelTries] = useState(0);

  const tokenName = useMemo(() => new Map(tokens.map((t) => [t.id, t.label])), [tokens]);
  const pageById = useMemo(() => new Map(pages.map((p) => [p.id, p])), [pages]);
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const shown = useMemo(() => {
    const term = filter.trim().toLowerCase();
    return pages
      .filter((p) => group === "all" || (group === "none" ? !assignments[p.id] : isInGroup(assignments[p.id], group, groupById)))
      .filter((p) => !term || p.name.toLowerCase().includes(term) || p.id.includes(term))
      .sort((a, b) => a.name.localeCompare(b.name, "vi"));
  }, [pages, group, filter, assignments, groupById]);
  const allShownPicked = shown.length > 0 && shown.every((p) => picked.has(p.id));
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleShown = () => setPicked((s) => { const n = new Set(s); for (const p of shown) { if (allShownPicked) n.delete(p.id); else n.add(p.id); } return n; });

  const imageList = media === "images" ? [...uploads.map((u) => u.url), ...urlLines(images)] : [];
  const scheduledAt = when === "at" ? Math.floor(new Date(at).getTime() / 1000) : null;
  const problem =
    !picked.size ? "Chọn ít nhất một Trang"
    : media === "video" && videoBusy ? "Đang tải video lên…"
    : !message.trim() && !link.trim() && !imageList.length && !(media === "video" && video.trim()) ? "Nhập nội dung, link, ảnh hoặc video"
    : uploading ? "Đang tải ảnh lên…"
    : imageList.length > 10 ? "Tối đa 10 ảnh mỗi bài"
    : media === "video" && !video.trim() ? "Chọn video hoặc dán link video"
    : scheduledAt !== null && (scheduledAt < Date.now() / 1000 + 600 || scheduledAt > Date.now() / 1000 + 30 * 86400) ? "Giờ hẹn phải sau ít nhất 10 phút và trong vòng 30 ngày"
    : null;

  async function addFiles(list: FileList | File[] | null) {
    const files = [...(list ?? [])].filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|gif|webp|heic|heif)$/i.test(f.name));
    if (!files.length) return;
    const room = 10 - imageList.length;
    if (room <= 0) { notify.warn("Tối đa 10 ảnh mỗi bài"); return; }
    if (files.length > room) notify.warn(`Chỉ thêm ${room} ảnh đầu (tối đa 10 ảnh mỗi bài)`);
    setUploading((n) => n + Math.min(room, files.length));
    // One at a time, in the order picked: the post shows photos in this order.
    for (const file of files.slice(0, room)) {
      try {
        const img = await uploadImage(file);
        setUploads((u) => [...u, img]);
      } catch (e) {
        notify.error(e instanceof Error ? e.message : "Không tải được ảnh");
      } finally { setUploading((n) => n - 1); }
    }
  }
  const removeUpload = (id: string) => {
    setUploads((u) => u.filter((x) => x.id !== id));
    void fetch(`/api/media?id=${encodeURIComponent(id)}`, { method: "DELETE", cache: "no-store" }).catch(() => undefined);
  };

  const unlabelled = (pendingOnly: boolean) => Object.entries(results).filter(([, r]) => r.ok && r.aiLabel && !r.aiLabel.ok && (!pendingOnly || r.aiLabel.pending));
  /** Label posts that are up but have no label yet. Never posts anything again. */
  async function labelAgain(pendingOnly: boolean) {
    const rows = unlabelled(pendingOnly).slice(0, LABELS_PER_CALL);
    if (!rows.length || labelling) return;
    setLabelling(true);
    try {
      const posts = rows.map(([pageId, r]) => ({ pageId, postId: r.ok ? r.postId : "", tokens: pageById.get(pageId)?.tokenIds ?? [] }));
      const res = await postJson("/api/insight/ai-label", { posts }, { cache: "no-store" });
      const data = await res.json().catch(() => ({})) as { results?: Record<string, AiLabel>; error?: string };
      if (!res.ok || !data.results) { if (!pendingOnly) notify.error(data.error ?? `Lỗi máy chủ (HTTP ${res.status})`); return; }
      setResults((cur) => {
        const next = { ...cur };
        for (const p of posts) {
          const r = next[p.pageId], label = data.results![p.postId.startsWith(`${p.pageId}_`) ? p.postId : `${p.pageId}_${p.postId}`];
          // Only the same post: another one may have been published on this Page meanwhile.
          if (r?.ok && r.postId === p.postId && label) next[p.pageId] = { ...r, aiLabel: label };
        }
        return next;
      });
    } catch { if (!pendingOnly) notify.error("Mất kết nối — thử lại"); }
    finally { setLabelling(false); setLabelTries((n) => n + 1); }
  }
  const waiting = !running && !labelling && labelTries < LABEL_TRIES && unlabelled(true).length > 0;
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => void labelAgain(true), LABEL_RETRY_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restarted by each finished try
  }, [waiting, labelTries]);

  async function publish() {
    if (problem || running) return;
    const targets = [...picked].map((id) => pageById.get(id)).filter((p): p is Page => !!p);
    const ok = await confirmDialog({
      title: scheduledAt ? "Hẹn giờ đăng bài" : "Đăng bài lên Trang",
      message: `${scheduledAt ? `Hẹn đăng lúc ${new Date(scheduledAt * 1000).toLocaleString("vi-VN")}` : "Đăng ngay"} lên ${targets.length} Trang${imageList.length ? ` · ${imageList.length} ảnh` : media === "video" ? " · 1 video" : ""}${aiLabel ? " · gắn nhãn AI" : ""}. Mỗi Trang đăng 1 lần bằng token đang quản lý nó.`,
      confirmLabel: scheduledAt ? "Hẹn giờ" : "Đăng",
    });
    if (!ok) return;
    const post = { message: message.trim(), link: media === "none" ? link.trim() || null : null, imageUrls: imageList, videoUrl: media === "video" ? video.trim() : null, scheduledAt, aiLabel };
    setResults({}); setLabelTries(0); setRunning({ done: 0, total: targets.length });
    // As many Pages per request as the server takes (it says how many; photos cost more calls).
    let per = Math.max(1, Math.min(10, Math.floor(40 / (1 + (imageList.length > 1 ? imageList.length + 1 : 1) + (aiLabel ? 3 : 0)))));
    let done = 0, okCount = 0;
    try {
      for (let i = 0; i < targets.length; i += per) {
        const chunk = targets.slice(i, i + per);
        let res: Response;
        try {
          res = await fetch("/api/insight/publish", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ pages: chunk.map((p) => ({ pageId: p.id, tokens: p.tokenIds })), post }) });
        } catch { for (const p of chunk) setResults((r) => ({ ...r, [p.id]: { ok: false, error: "Mất kết nối — kiểm tra Trang trước khi đăng lại" } })); done += chunk.length; setRunning({ done, total: targets.length }); continue; }
        const data = await res.json().catch(() => ({})) as { results?: Record<string, Result>; maxPages?: number; error?: string };
        if (!res.ok || data.error) {
          if (res.status === 400) { notify.error(data.error ?? "Bài đăng không hợp lệ"); break; }
          for (const p of chunk) setResults((r) => ({ ...r, [p.id]: { ok: false, error: data.error ?? `Lỗi máy chủ (HTTP ${res.status}) — kiểm tra Trang trước khi đăng lại` } }));
        } else {
          setResults((r) => ({ ...r, ...data.results }));
          okCount += Object.values(data.results ?? {}).filter((x) => x.ok).length;
          if (data.maxPages) per = data.maxPages;
        }
        done += chunk.length; setRunning({ done, total: targets.length });
      }
    } finally { setRunning(null); }
    if (okCount) notify.success(`${scheduledAt ? "Đã hẹn giờ" : "Đã đăng"} trên ${okCount}/${targets.length} Trang.`);
    if (okCount < targets.length) notify.warn(`${targets.length - okCount} Trang chưa đăng được — xem lý do bên dưới.`);
  }

  const resultRows = Object.entries(results);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.15fr) minmax(280px, 0.85fr)", gap: 20, alignItems: "start" }} className="insight-publish">
      <section className="card" style={{ display: "grid", gap: 12 }}>
        <h2 className="h2-serif" style={{ fontSize: 18, margin: 0 }}>Soạn bài</h2>
        <label style={{ display: "grid", gap: 6, fontSize: 12, color: "var(--muted)" }}>Nội dung
          <textarea className="input" rows={6} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Viết nội dung bài đăng…" style={{ fontSize: 14 }} />
          <small style={{ textAlign: "right" }}>{message.length.toLocaleString("vi-VN")} ký tự</small>
        </label>
        <div className="btn-group" role="tablist" aria-label="Loại bài">
          {([["none", "Chữ / link", Link2], ["images", "Ảnh", ImageIcon], ["video", "Video", Video]] as const).map(([k, label, Icon]) => (
            <button key={k} role="tab" aria-selected={media === k} className={`btn-seg${media === k ? " active" : ""}`} onClick={() => setMedia(k)}><Icon size={14} aria-hidden="true" /> {label}</button>
          ))}
        </div>
        {media === "none" && <label style={{ display: "grid", gap: 6, fontSize: 12, color: "var(--muted)" }}>Link (tuỳ chọn — Facebook hiện thẻ xem trước)
          <input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" /></label>}
        {media === "images" && <div style={{ display: "grid", gap: 8 }}>
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); void addFiles(e.dataTransfer.files); }}
            style={{ border: `1.5px dashed ${dragOver ? "var(--accent)" : "var(--line)"}`, borderRadius: 10, padding: 12, display: "grid", gap: 10, background: dragOver ? "var(--accent-soft)" : undefined }}
          >
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <button type="button" className="btn" onClick={() => fileInput.current?.click()} disabled={imageList.length >= 10}>
                {uploading ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <Upload size={15} aria-hidden="true" />} {uploading ? `Đang tải ${uploading} ảnh…` : "Chọn ảnh từ máy"}
              </button>
              <small style={{ color: "var(--muted)" }}>hoặc kéo thả ảnh vào đây · JPG, PNG, GIF, WebP · tối đa 10 ảnh (nhiều ảnh thành một bài)</small>
              <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/gif,image/webp,image/heic,image/heif" multiple hidden onChange={(e) => { void addFiles(e.target.files); e.target.value = ""; }} />
            </div>
            {imageList.length > 0 && <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {uploads.map((u, i) => (
                <span key={u.id} style={{ position: "relative" }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={u.url} alt={u.name ?? `Ảnh ${i + 1}`} title={u.name ?? undefined} style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8, border: "1px solid var(--line)", display: "block" }} />
                  <button type="button" onClick={() => removeUpload(u.id)} aria-label={`Bỏ ảnh ${u.name ?? i + 1}`} title="Bỏ ảnh này"
                    style={{ position: "absolute", top: -6, right: -6, width: 22, height: 22, borderRadius: 11, border: "1px solid var(--line)", background: "var(--bg-1)", color: "var(--ink)", display: "grid", placeItems: "center", cursor: "pointer", padding: 0 }}>
                    <X size={12} aria-hidden="true" />
                  </button>
                </span>
              ))}
              {urlLines(images).map((u, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={`url-${i}`} src={u} alt={`Ảnh link ${i + 1}`} style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8, border: "1px solid var(--line)" }} />
              ))}
            </span>}
          </div>
          <label style={{ display: "grid", gap: 6, fontSize: 12, color: "var(--muted)" }}>Hoặc dán link ảnh công khai, mỗi dòng một ảnh
            <textarea className="input" rows={2} value={images} onChange={(e) => setImages(e.target.value)} placeholder={"https://…/anh1.jpg\nhttps://…/anh2.jpg"} />
          </label>
        </div>}
        {/* Stays mounted, so switching to another tab does not lose an upload under way. */}
        <div hidden={media !== "video"}><VideoPicker value={video} onChange={setVideo} onBusy={setVideoBusy} /></div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="radio" checked={when === "now"} onChange={() => setWhen("now")} /> Đăng ngay</label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="radio" checked={when === "at"} onChange={() => setWhen("at")} /><CalendarClock size={14} aria-hidden="true" /> Hẹn giờ</label>
          {when === "at" && <input className="input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} style={{ width: "auto" }} />}
        </div>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
          <input type="checkbox" checked={aiLabel} onChange={(e) => setAiLabel(e.target.checked)} /><Sparkles size={14} aria-hidden="true" /> Gắn nhãn AI của Facebook (nội dung làm bằng AI)
        </label>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn btn-primary" disabled={!!problem || !!running} onClick={() => void publish()}>
            {running ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}
            {running ? `Đang đăng ${running.done}/${running.total}…` : `${when === "at" ? "Hẹn giờ đăng" : "Đăng"} lên ${picked.size} Trang`}
          </button>
          {problem && !running && <small style={{ color: "var(--muted)" }}>{problem}</small>}
        </div>
        <small style={{ color: "var(--muted)", lineHeight: 1.6 }}>Ảnh và video tải lên được giữ 48 giờ (đủ cho cả bài hẹn giờ — Facebook lấy file ngay khi hẹn). Link ảnh / video phải là link công khai Facebook tải được. Bài hẹn giờ hiện ở tab <b>Nội dung › Đã lên lịch</b>. Mỗi Trang chỉ gửi 1 lần — nếu báo lỗi không rõ, kiểm tra Trang trước khi đăng lại để tránh trùng.</small>
        {resultRows.length > 0 && <div style={{ borderTop: "1px solid var(--line)", paddingTop: 10, display: "grid", gap: 6 }}>
          <b style={{ fontSize: 13 }}>Kết quả</b>
          {resultRows.map(([pageId, r]) => (
            <div key={pageId} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5 }}>
              {r.ok ? <CheckCircle2 size={15} style={{ color: "var(--good)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" /> : <XCircle size={15} style={{ color: "var(--danger)", flexShrink: 0, marginTop: 2 }} aria-hidden="true" />}
              <span style={{ minWidth: 0 }}>
                <b>{pageById.get(pageId)?.name ?? pageId}</b>{" "}
                {r.ok
                  ? <>· {r.scheduled ? "đã hẹn giờ" : "đã đăng"} qua {r.via} · <a href={`https://www.facebook.com/${r.postId}`} target="_blank" rel="noreferrer">xem bài <ExternalLink size={11} aria-hidden="true" /></a>{r.aiLabel && (r.aiLabel.ok ? " · đã gắn nhãn AI"
                    : <span style={{ color: r.aiLabel.pending ? "var(--muted)" : "var(--danger)" }}> · {r.aiLabel.pending ? "chờ Facebook xử lý xong để gắn nhãn AI" : `chưa gắn được nhãn AI: ${r.aiLabel.error}`}</span>)}</>
                  : <span style={{ color: "var(--danger)" }}>· {r.error}</span>}
              </span>
            </div>
          ))}
          {unlabelled(false).length > 0 && !running && <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button className="btn" style={{ fontSize: 12, padding: "3px 10px" }} disabled={labelling} onClick={() => void labelAgain(false)}>
              {labelling ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />} Gắn lại nhãn AI
            </button>
            <small style={{ color: "var(--muted)" }}>Bài đã lên Trang, chỉ còn thiếu nhãn.{waiting ? " Web tự thử lại mỗi 30 giây khi tab này còn mở." : ""}</small>
          </div>}
        </div>}
      </section>

      <section className="card" style={{ display: "grid", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
          <h2 className="h2-serif" style={{ fontSize: 18, margin: 0 }}>Chọn Trang</h2>
          <small style={{ color: "var(--muted)" }}>{picked.size} / {pages.length} đã chọn</small>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <select className="input" value={String(group)} onChange={(e) => setGroup(e.target.value === "all" || e.target.value === "none" ? e.target.value : Number(e.target.value))} style={{ width: "auto", fontSize: 12 }} aria-label="Lọc theo nhóm Trang">
            <option value="all">Tất cả nhóm</option>
            <option value="none">Chưa có nhóm</option>
            {orderGroups(groups).map((g) => <option key={g.id} value={g.id}>{groupLabel(g, groupById)}</option>)}
          </select>
          <input className="input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Lọc Trang…" style={{ flex: "1 1 120px", fontSize: 12 }} />
          <button className="btn" style={{ fontSize: 12, padding: "3px 10px" }} onClick={toggleShown} disabled={!shown.length}>{allShownPicked ? "Bỏ chọn" : "Chọn hết"} ({shown.length})</button>
        </div>
        <div style={{ maxHeight: 520, overflowY: "auto", border: "1px solid var(--line)", borderRadius: 10 }}>
          {shown.length === 0 ? <div style={{ padding: 14, fontSize: 12, color: "var(--muted)" }}>Không có Trang khớp.</div> : shown.map((p) => {
            const r = results[p.id];
            return (
              <label key={p.id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 12px", borderBottom: "1px solid var(--line)", cursor: "pointer" }}>
                <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span className="insight-ellipsis" style={{ display: "block", fontSize: 13, color: "var(--ink)" }} title={p.name}>{p.name}</span>
                  <span style={{ fontSize: 11, color: "var(--dim)" }}>qua {p.tokenIds.map((id) => tokenName.get(id) ?? `Token #${id}`).join(", ")}</span>
                </span>
                {r && (r.ok ? <CheckCircle2 size={15} style={{ color: "var(--good)" }} aria-label="Đã đăng" /> : <XCircle size={15} style={{ color: "var(--danger)" }} aria-label="Lỗi" />)}
              </label>
            );
          })}
        </div>
      </section>
    </div>
  );
}
