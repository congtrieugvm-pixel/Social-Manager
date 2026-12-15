// Images uploaded for "Đăng bài" (website, the "Tải ảnh lên" link, or Claude through MCP).
// R2 is not enabled, so the bytes live in D1 (base64 pieces under the 2 MB row limit) for 48 hours
// and are served at a public, unguessable URL (/api/media/<id>). Facebook fetches that URL like any
// other image link, so publishing itself is unchanged. Only real JPEG / PNG / GIF / WebP files are
// kept (checked by their first bytes, not by the name or the type the client claims).

import { and, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { mediaChunks, mediaFiles, mediaUploadLinks } from "@/lib/db/schema";
import { AuthError } from "@/lib/auth";
import { sha256Hex } from "@/lib/ext-auth";

export const MEDIA_TTL = 48 * 3600;
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const CHUNK_CHARS = 1_500_000; // base64 characters per row (≈1.1 MB of image)
const MAX_LIVE_FILES = 100;
const MAX_LIVE_BYTES = 200 * 1024 * 1024;
export const UPLOAD_LINK_TTL = 2 * 3600;

const now = () => Math.floor(Date.now() / 1000);
const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomId = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
export const MEDIA_ID_RE = /^[A-Za-z0-9_-]{43}$/;

/** The image type from the file's first bytes, or null when it is not an image we accept. */
export function sniffImage(b: Uint8Array): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

export const mediaUrl = (origin: string, id: string) => `${origin.replace(/\/+$/, "")}/api/media/${id}`;

const cleanName = (name: unknown) => {
  const s = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120) : "";
  return s || null;
};

/** Drop expired files (a few at a time — called on every upload). */
export async function purgeExpired(limit = 20) {
  const old = await db.select({ id: mediaFiles.id }).from(mediaFiles).where(lt(mediaFiles.expiresAt, now())).limit(limit);
  if (!old.length) return 0;
  const ids = old.map((r) => r.id);
  await db.delete(mediaChunks).where(inArray(mediaChunks.fileId, ids));
  await db.delete(mediaFiles).where(inArray(mediaFiles.id, ids));
  return ids.length;
}

export interface MediaInfo { id: string; name: string | null; mime: string; size: number; url: string; uploadedAt: string; expiresAt: string }
const info = (origin: string, f: typeof mediaFiles.$inferSelect): MediaInfo => ({
  id: f.id, name: f.name, mime: f.mime, size: f.size, url: mediaUrl(origin, f.id),
  uploadedAt: new Date(f.createdAt * 1000).toISOString(), expiresAt: new Date(f.expiresAt * 1000).toISOString(),
});

/** Keep one uploaded image for `owner`. Throws a readable AuthError (400/413/429) when refused. */
export async function saveImage(owner: number, bytes: Uint8Array, name: unknown, origin: string): Promise<MediaInfo> {
  if (!bytes.length) throw new AuthError("File rỗng", 400);
  if (bytes.length > MAX_IMAGE_BYTES) throw new AuthError(`Ảnh quá lớn (tối đa ${MAX_IMAGE_BYTES / 1024 / 1024} MB)`, 413);
  const mime = sniffImage(bytes);
  if (!mime) throw new AuthError("Chỉ nhận ảnh JPG, PNG, GIF hoặc WebP", 400);
  await purgeExpired();
  const t = now();
  const [live] = await db.select({ n: sql<number>`count(*)`, bytes: sql<number>`coalesce(sum(${mediaFiles.size}), 0)` })
    .from(mediaFiles).where(and(eq(mediaFiles.ownerUserId, owner), gt(mediaFiles.expiresAt, t)));
  if (Number(live.n) >= MAX_LIVE_FILES || Number(live.bytes) + bytes.length > MAX_LIVE_BYTES)
    throw new AuthError("Đã tải quá nhiều ảnh trong 48 giờ — xoá bớt ảnh cũ rồi thử lại", 429);

  const id = randomId();
  const b64 = Buffer.from(bytes).toString("base64");
  const chunks = Math.ceil(b64.length / CHUNK_CHARS);
  // The pieces first, the file row last: a half-finished upload is never served.
  for (let i = 0; i < chunks; i++) await db.insert(mediaChunks).values({ fileId: id, seq: i, data: b64.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS) });
  const row = { id, ownerUserId: owner, name: cleanName(name), mime, size: bytes.length, chunks, createdAt: t, expiresAt: t + MEDIA_TTL };
  await db.insert(mediaFiles).values(row);
  return info(origin, row);
}

/** This user's images still kept (newest first). */
export async function listImages(owner: number, origin: string, limit = 50): Promise<MediaInfo[]> {
  const rows = await db.select().from(mediaFiles)
    .where(and(eq(mediaFiles.ownerUserId, owner), gt(mediaFiles.expiresAt, now())))
    .orderBy(desc(mediaFiles.createdAt)).limit(limit);
  return rows.map((r) => info(origin, r));
}

export async function deleteImage(owner: number, id: string) {
  const [f] = await db.select({ id: mediaFiles.id }).from(mediaFiles).where(and(eq(mediaFiles.id, id), eq(mediaFiles.ownerUserId, owner)));
  if (!f) throw new AuthError("Không tìm thấy ảnh", 404);
  await db.delete(mediaFiles).where(eq(mediaFiles.id, id));
  await db.delete(mediaChunks).where(eq(mediaChunks.fileId, id));
  return { ok: true };
}

/** Public URLs for image ids this user uploaded (refuses unknown / expired / someone else's). */
export async function imageUrlsFor(owner: number, ids: string[], origin: string): Promise<string[]> {
  if (!ids.length) return [];
  if (ids.some((id) => !MEDIA_ID_RE.test(id))) throw new AuthError("image_ids: id ảnh không hợp lệ (lấy từ list_uploaded_images)", 400);
  const rows = await db.select({ id: mediaFiles.id }).from(mediaFiles)
    .where(and(inArray(mediaFiles.id, ids), eq(mediaFiles.ownerUserId, owner), gt(mediaFiles.expiresAt, now())));
  const have = new Set(rows.map((r) => r.id));
  const missing = ids.filter((id) => !have.has(id));
  if (missing.length) throw new AuthError(`Không tìm thấy ${missing.length} ảnh (đã hết hạn 48 giờ hoặc không phải của bạn)`, 400);
  return ids.map((id) => mediaUrl(origin, id));
}

/** The stored image for the public URL; null when unknown, expired or incomplete. Pieces are read
 *  one query each (a whole 6 MB image in one D1 result is needlessly large). */
export async function openImage(id: string): Promise<{ mime: string; size: number; bytes: Uint8Array } | null> {
  if (!MEDIA_ID_RE.test(id)) return null;
  const [f] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, id));
  if (!f || f.expiresAt <= now()) return null;
  const parts: string[] = [];
  for (let seq = 0; seq < f.chunks; seq++) {
    const [c] = await db.select({ data: mediaChunks.data }).from(mediaChunks).where(and(eq(mediaChunks.fileId, id), eq(mediaChunks.seq, seq)));
    if (!c) return null;
    parts.push(c.data);
  }
  const bytes = new Uint8Array(Buffer.from(parts.join(""), "base64"));
  return bytes.length === f.size ? { mime: f.mime, size: f.size, bytes } : null;
}

// ── "Tải ảnh lên" links ─────────────────────────────────────────────────────────────────────
/** A link that lets anyone holding it upload images for `owner` for 2 hours (no sign-in). */
export async function createUploadLink(owner: number, origin: string) {
  const token = "sml_" + randomId();
  const t = now();
  await db.delete(mediaUploadLinks).where(lt(mediaUploadLinks.expiresAt, t));
  await db.insert(mediaUploadLinks).values({ tokenHash: await sha256Hex(token), ownerUserId: owner, createdAt: t, expiresAt: t + UPLOAD_LINK_TTL });
  const base = origin.replace(/\/+$/, "");
  return {
    token,
    page: `${base}/tai-anh?t=${token}`,
    postUrl: `${base}/api/media?t=${token}`,
    host: new URL(base).host,
    expiresAt: new Date((t + UPLOAD_LINK_TTL) * 1000).toISOString(),
  };
}

/** The owner an upload link belongs to, or throws 401 when it is wrong or expired. */
export async function ownerOfUploadLink(token: string): Promise<number> {
  if (!/^sml_[A-Za-z0-9_-]{43}$/.test(token)) throw new AuthError("Link tải ảnh không hợp lệ", 401);
  const [l] = await db.select().from(mediaUploadLinks).where(eq(mediaUploadLinks.tokenHash, await sha256Hex(token)));
  if (!l || l.expiresAt <= now()) throw new AuthError("Link tải ảnh đã hết hạn — xin link mới", 401);
  return l.ownerUserId;
}
