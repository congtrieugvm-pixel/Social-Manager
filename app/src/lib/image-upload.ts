// Browser side of "Tải ảnh lên": shrink big photos (keeps uploads small and the Worker's CPU low),
// then POST the bytes to /api/media. Used by the Insight "Đăng bài" tab and the /tai-anh page.

export interface UploadedImage { id: string; name: string | null; mime: string; size: number; url: string }

const MAX_SIDE = 2048;         // Facebook shows photos at most ~2048 px wide
const SHRINK_ABOVE = 1_500_000; // bytes

async function shrink(file: File): Promise<Blob> {
  // GIFs keep their animation; small images go as they are.
  if (file.type === "image/gif" || (file.size <= SHRINK_ABOVE && !/heic|heif/i.test(file.type))) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); // transparent PNG → white, not black, as JPEG
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.88));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file; // the server still checks the type and size
  }
}

/** Upload one image. `token` = a "Tải ảnh lên" link token (no sign-in needed). Throws a readable error. */
export async function uploadImage(file: File, token?: string | null): Promise<UploadedImage> {
  if (!/^image\//.test(file.type) && !/\.(jpe?g|png|gif|webp|heic|heif)$/i.test(file.name)) throw new Error(`${file.name}: không phải ảnh`);
  const body = await shrink(file);
  const res = await fetch(`/api/media${token ? `?t=${encodeURIComponent(token)}` : ""}`, {
    method: "POST", cache: "no-store",
    headers: { "content-type": body.type || "application/octet-stream", "x-file-name": encodeURIComponent(file.name.slice(0, 120)) },
    body,
  });
  const data = await res.json().catch(() => ({})) as { image?: UploadedImage; error?: string };
  if (!res.ok || !data.image) throw new Error(`${file.name}: ${data.error ?? `lỗi máy chủ (HTTP ${res.status})`}`);
  return data.image;
}
