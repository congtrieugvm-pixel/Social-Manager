"use client";

import { useRef, useState } from "react";
import { CheckCircle2, Loader2, Upload, XCircle } from "lucide-react";
import { uploadImage, type UploadedImage } from "@/lib/image-upload";

type Row = { key: string; name: string; state: "uploading" | "done" | "error"; image?: UploadedImage; error?: string };

export function UploadBox({ token }: { token: string }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const done = rows.filter((r) => r.state === "done").length;
  const busy = rows.some((r) => r.state === "uploading");

  async function add(list: FileList | null) {
    const files = [...(list ?? [])];
    for (const file of files) {
      const key = `${Date.now()}-${Math.random()}`;
      setRows((r) => [...r, { key, name: file.name, state: "uploading" }]);
      try {
        const image = await uploadImage(file, token);
        setRows((r) => r.map((x) => x.key === key ? { ...x, state: "done", image } : x));
      } catch (e) {
        setRows((r) => r.map((x) => x.key === key ? { ...x, state: "error", error: e instanceof Error ? e.message : "Không tải được" } : x));
      }
    }
  }

  if (!token) {
    return <div className="card" style={{ maxWidth: 520, margin: "40px auto", display: "grid", gap: 8 }}>
      <h1 className="h2-serif" style={{ fontSize: 20, margin: 0 }}>Tải ảnh lên</h1>
      <p style={{ color: "var(--muted)", margin: 0 }}>Link này thiếu mã. Hãy mở đúng link Claude (hoặc website) đã gửi.</p>
    </div>;
  }

  return (
    <div className="card" style={{ maxWidth: 620, margin: "32px auto", display: "grid", gap: 14 }}>
      <div>
        <h1 className="h2-serif" style={{ fontSize: 22, margin: 0 }}>Tải ảnh lên để đăng bài</h1>
        <p style={{ color: "var(--muted)", margin: "6px 0 0", fontSize: 13.5, lineHeight: 1.6 }}>
          Chọn hoặc kéo thả ảnh (JPG, PNG, GIF, WebP). Xong thì quay lại Claude và nói <b>“đã tải xong”</b> — Claude sẽ thấy các ảnh này.
          Link dùng được trong 2 giờ; ảnh được giữ 48 giờ.
        </p>
      </div>
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); void add(e.dataTransfer.files); }}
        onClick={() => input.current?.click()}
        role="button" tabIndex={0}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.current?.click(); } }}
        style={{ border: `2px dashed ${dragOver ? "var(--accent)" : "var(--line-strong)"}`, background: dragOver ? "var(--accent-soft)" : "var(--bg-1)", borderRadius: 12, padding: "34px 16px", textAlign: "center", cursor: "pointer", display: "grid", gap: 8, justifyItems: "center" }}
      >
        <Upload size={26} aria-hidden="true" style={{ color: "var(--accent)" }} />
        <b>Bấm để chọn ảnh, hoặc kéo thả vào đây</b>
        <small style={{ color: "var(--muted)" }}>Ảnh lớn được thu nhỏ còn tối đa 2048 px trước khi gửi</small>
        <input ref={input} type="file" accept="image/jpeg,image/png,image/gif,image/webp,image/heic,image/heif" multiple hidden onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
      </div>
      {rows.length > 0 && <div style={{ display: "grid", gap: 8 }}>
        {rows.map((r) => (
          <div key={r.key} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13 }}>
            {r.image
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={r.image.url} alt={r.name} style={{ width: 48, height: 48, objectFit: "cover", borderRadius: 8, border: "1px solid var(--line)" }} />
              : <span style={{ width: 48, height: 48, borderRadius: 8, border: "1px solid var(--line)", display: "grid", placeItems: "center" }}>
                  {r.state === "uploading" ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <XCircle size={16} style={{ color: "var(--danger)" }} aria-hidden="true" />}
                </span>}
            <span style={{ minWidth: 0, flex: 1 }}>
              <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</span>
              <small style={{ color: r.state === "error" ? "var(--danger)" : "var(--muted)" }}>
                {r.state === "uploading" ? "Đang tải…" : r.state === "error" ? r.error : `Đã tải · ${Math.round((r.image?.size ?? 0) / 1024)} KB`}
              </small>
            </span>
            {r.state === "done" && <CheckCircle2 size={16} style={{ color: "var(--good)" }} aria-label="Đã tải" />}
          </div>
        ))}
      </div>}
      {done > 0 && !busy && <p style={{ margin: 0, padding: "10px 12px", borderRadius: 10, background: "var(--accent-soft)", fontSize: 13.5 }}>
        Đã tải lên {done} ảnh. Quay lại Claude và nói “đã tải xong”.
      </p>}
    </div>
  );
}
