"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Trash2, Upload, X } from "lucide-react";
import { confirmDialog, notify } from "@/app/_components/notify";
import { deleteUploadedVideo, uploadVideo, type UploadedVideo } from "@/lib/video-upload";

// The video of a post: a file from this computer (kept 48 hours), one uploaded earlier, or a public link.

const size = (b: number) => b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`;

export function VideoPicker({ value, onChange, onBusy }: { value: string; onChange: (url: string) => void; onBusy: (busy: boolean) => void }) {
  const [videos, setVideos] = useState<UploadedVideo[]>([]);
  const [job, setJob] = useState<{ name: string; total: number; sent: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const cancel = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/media/videos", { cache: "no-store" }).catch(() => null);
    const data = await res?.json().catch(() => null) as { videos?: UploadedVideo[] } | null;
    if (data?.videos) setVideos(data.videos);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const uploading = !!job;
  useEffect(() => {
    if (!uploading) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);

  async function add(list: FileList | null) {
    const file = list?.[0];
    if (!file || cancel.current) return;
    if (!/\.(mp4|mov|m4v)$/i.test(file.name) && !/^video\/(mp4|quicktime|x-m4v)$/.test(file.type)) { notify.warn("Chỉ nhận video MP4 hoặc MOV"); return; }
    const c = cancel.current = new AbortController();
    setJob({ name: file.name, total: file.size, sent: 0 }); onBusy(true);
    try {
      const v = await uploadVideo(file, c.signal, (sent) => setJob((j) => j && { ...j, sent }));
      setVideos((all) => [v, ...all.filter((x) => x.id !== v.id)]);
      onChange(v.url);
      notify.success(`Đã tải xong ${file.name}`);
    } catch (e) {
      if (!c.signal.aborted) notify.error(`${file.name}: ${e instanceof Error ? e.message : "không tải được video"}`);
    } finally { cancel.current = null; setJob(null); onBusy(false); }
  }

  async function remove(v: UploadedVideo) {
    const ok = await confirmDialog({
      title: "Xoá video đã tải lên",
      message: `Xoá "${v.name ?? "video"}" khỏi kho. Nếu vừa đăng hoặc hẹn giờ bằng video này, hãy đợi Facebook xử lý xong rồi mới xoá, nếu không bài có thể bị lỗi.`,
      confirmLabel: "Xoá",
    });
    if (!ok) return;
    const res = await deleteUploadedVideo(v.id).catch(() => null);
    if (!res?.ok) { notify.error((await res?.json().catch(() => null) as { error?: string } | null)?.error ?? "Chưa xoá được video"); return; }
    setVideos((all) => all.filter((x) => x.id !== v.id));
    if (value === v.url) onChange("");
  }

  const percent = job ? Math.min(100, Math.floor((job.sent / job.total) * 100)) : 0;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); void add(e.dataTransfer.files); }}
        style={{ border: `1.5px dashed ${dragOver ? "var(--accent)" : "var(--line)"}`, borderRadius: 10, padding: 12, display: "grid", gap: 10, background: dragOver ? "var(--accent-soft)" : undefined }}
      >
        {job ? <div style={{ display: "grid", gap: 6, fontSize: 12.5 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Loader2 size={15} className="spin" style={{ flexShrink: 0 }} aria-hidden="true" />
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{job.name}</span>
            <span style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{percent === 100 ? "Đang ghép video…" : `${percent}% · ${size(job.sent)} / ${size(job.total)}`}</span>
            <button type="button" className="btn" onClick={() => cancel.current?.abort()}><X size={14} aria-hidden="true" /> Huỷ</button>
          </div>
          <div role="progressbar" aria-label="Tiến độ tải video" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} style={{ height: 6, borderRadius: 3, background: "var(--line)", overflow: "hidden" }}>
            <div style={{ width: `${percent}%`, height: "100%", background: "var(--accent)", transition: "width .2s" }} />
          </div>
          <small style={{ color: "var(--muted)" }}>Giữ trang này mở cho tới khi tải xong.</small>
        </div> : <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <button type="button" className="btn" onClick={() => fileInput.current?.click()}><Upload size={15} aria-hidden="true" /> Chọn video từ máy</button>
          <small style={{ color: "var(--muted)" }}>hoặc kéo thả vào đây · MP4, MOV · tối đa 2 GB · tự xoá sau 48 giờ</small>
          <input ref={fileInput} type="file" accept="video/mp4,video/quicktime,.mp4,.mov,.m4v" hidden onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
        </div>}
        {videos.length > 0 && <div role="radiogroup" aria-label="Video đã tải lên" style={{ display: "grid", gap: 4, maxHeight: 180, overflowY: "auto" }}>
          {videos.map((v) => (
            <div key={v.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12.5 }}>
              <label style={{ display: "flex", gap: 8, alignItems: "center", flex: 1, minWidth: 0, cursor: "pointer" }}>
                <input type="radio" name="uploaded-video" checked={value === v.url} onChange={() => onChange(v.url)} />
                <span title={v.name ?? undefined} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v.name ?? "Video"}</span>
              </label>
              <small style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{size(v.size)} · giữ tới {new Date(v.expiresAt).toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</small>
              <button type="button" className="btn" onClick={() => void remove(v)} aria-label={`Xoá ${v.name ?? "video"}`} title="Xoá khỏi kho" style={{ padding: 6 }}><Trash2 size={13} aria-hidden="true" /></button>
            </div>
          ))}
        </div>}
      </div>
      <label style={{ display: "grid", gap: 6, fontSize: 12, color: "var(--muted)" }}>Hoặc dán link video công khai (Facebook tự tải về, MP4)
        <input className="input" value={value} onChange={(e) => onChange(e.target.value)} placeholder="https://…/video.mp4" />
      </label>
    </div>
  );
}
