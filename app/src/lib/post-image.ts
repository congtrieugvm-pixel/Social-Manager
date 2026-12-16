// MCP tool compose_post_image: checks the request, has the composer Worker (workers/image-composer)
// build the 1080×1080 JPEG, and keeps it with the other uploaded images (lib/media-store.ts, 48 h).

import { AuthError } from "@/lib/auth";
import { saveImage } from "@/lib/media-store";

export const PHOTO_HOSTS = ["upload.wikimedia.org", "live.staticflickr.com"];
export const POST_IMAGE_SIZE = 1080;

export interface PostImageSpec {
  layout: "single" | "split";
  photos: Array<{ url: string; focus_x: number; focus_y: number }>;
  tag: string; headline: string; subline: string; credit: string;
}
interface Composer { fetch(input: string, init?: RequestInit): Promise<Response> }

const bad = (msg: string): never => { throw new AuthError(msg, 400); };

function photoUrl(v: unknown): string {
  let u: URL | null = null;
  try { u = new URL(String(v)); } catch { /* refused below */ }
  if (!u || u.protocol !== "https:" || u.port || u.username || u.password || !PHOTO_HOSTS.includes(u.hostname))
    return bad(`photos.url: chỉ nhận link ảnh https từ ${PHOTO_HOSTS.join(" hoặc ")}`);
  return u.href;
}

function focus(v: unknown, name: string, fallback: number): number {
  if (v == null) return fallback;
  if (typeof v !== "number" || !(v >= 0 && v <= 1)) return bad(`${name} phải là số từ 0 đến 1`);
  return v;
}

/** Text the Inter font can draw (Latin incl. Vietnamese, Greek, Cyrillic); emoji would come out blank. */
function text(v: unknown, name: string, max: number): string {
  if (v == null) return "";
  if (typeof v !== "string") return bad(`${name} phải là chữ`);
  const s = v.normalize("NFC").replace(/\s+/g, " ").trim();
  if (s.length > max) bad(`${name}: tối đa ${max} ký tự`);
  if (/[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]/u.test(s)
    || /[\p{Cc}\p{Cs}\p{Co}]/u.test(s) || /(?![©®™])\p{Extended_Pictographic}/u.test(s))
    bad(`${name}: có ký tự không vẽ được (emoji hoặc chữ ngoài bảng Latin/Hy Lạp/Kirin)`);
  return s;
}

export function checkPostImage(a: Record<string, unknown>): PostImageSpec {
  const layout = a.layout === "single" || a.layout === "split" ? a.layout : bad('layout phải là "single" hoặc "split"');
  const need = layout === "split" ? 2 : 1;
  const list = Array.isArray(a.photos) ? a.photos : [];
  if (list.length !== need) bad(`layout "${layout}" cần đúng ${need} ảnh trong photos`);
  const photos = list.map((p) => {
    const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
    return { url: photoUrl(o.url), focus_x: focus(o.focus_x, "focus_x", 0.5), focus_y: focus(o.focus_y, "focus_y", 0.3) };
  });
  const headline = text(a.headline, "headline", 60);
  if (!headline) bad("Thiếu headline");
  return { layout, photos, headline, tag: text(a.tag, "tag", 60), subline: text(a.subline, "subline", 100), credit: text(a.credit, "credit", 160) };
}

/** The `IMAGE_COMPOSER` service binding (Cloudflare only). */
function getComposer(): Composer | null {
  if (process.env.APP_RUNTIME !== "cloudflare") return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const cf = require("@opennextjs/cloudflare") as typeof import("@opennextjs/cloudflare");
    return (cf.getCloudflareContext().env as { IMAGE_COMPOSER?: Composer }).IMAGE_COMPOSER ?? null;
  } catch {
    return null;
  }
}

export async function composePostImage(owner: number, args: Record<string, unknown>, origin: string, composer = getComposer()) {
  const spec = checkPostImage(args);
  if (!composer) throw new AuthError("Ghép ảnh chỉ chạy trên máy chủ Cloudflare", 503);
  const res = await composer.fetch("https://image-composer/", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(spec) })
    .catch(() => null);
  if (!res?.ok) {
    const data = res ? await res.json().catch(() => null) as { error?: unknown } | null : null;
    throw new AuthError(typeof data?.error === "string" ? data.error : "Máy chủ ghép ảnh đang lỗi, thử lại sau", 502);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const base = typeof args.filename === "string" ? args.filename.replace(/[\\/]/g, "-").replace(/\.(jpe?g|png|webp|gif)$/i, "").trim().slice(0, 110) : "";
  const saved = await saveImage(owner, bytes, `${base || "post-image"}.jpg`, origin);
  return { id: saved.id, url: saved.url, width: POST_IMAGE_SIZE, height: POST_IMAGE_SIZE, size: saved.size };
}
