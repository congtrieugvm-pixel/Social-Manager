// Videos uploaded for Facebook posts. The bytes are received, kept (48 h) and served at
// /api/video/<id>.mp4 by the social-manager-video Worker (workers/video-store); this file makes the
// upload command and reads the list in D1.

import { and, desc, eq, gt } from "drizzle-orm";
import { db } from "@/lib/db";
import { mediaVideos } from "@/lib/db/schema";
import { AuthError } from "@/lib/auth";
import { createUploadLink } from "@/lib/media-store";
import { sha256Hex } from "@/lib/ext-auth";
import { MAX_VIDEO_BYTES, PART_BYTES, VIDEO_ID_RE } from "../../workers/video-store/limits.js";

export const MAX_VIDEO_GB = MAX_VIDEO_BYTES / 1024 ** 3;
const now = () => Math.floor(Date.now() / 1000);
const videoUrl = (origin: string, id: string) => `${origin.replace(/\/+$/, "")}/api/video/${id}.mp4`;

/** Where the browser sends the parts of one video (src/lib/video-upload.ts adds &size=…&part=…). */
export async function createBrowserUpload(owner: number, origin: string) {
  const { token } = await createUploadLink(owner, origin);
  // The id the Worker will give this video: lets the browser free the space when an upload is cancelled.
  const id = Buffer.from(await sha256Hex(`${token}:web`), "hex").toString("base64url");
  return { id, uploadUrl: `/api/video?t=${token}&u=web`, partBytes: PART_BYTES, maxBytes: MAX_VIDEO_BYTES };
}

/** A shell command (bash) that uploads one video in 32 MB parts, good for 2 hours and many files. */
export async function createVideoUploadLink(owner: number, origin: string) {
  const l = await createUploadLink(owner, origin);
  const postUrl = `${origin.replace(/\/+$/, "")}/api/video?t=${l.token}`;
  const command = [
    `F="/duong/dan/video.mp4"`,
    `P=${PART_BYTES}; S=$(($(wc -c < "$F"))); U=$(date +%s)$RANDOM`,
    `for i in $(seq 1 $(((S+P-1)/P))); do R=$(tail -c +$(((i-1)*P+1)) "$F" | head -c $P | curl -sS --retry 3 -X POST -H "Content-Type: application/octet-stream" -H "X-File-Name: $(basename "$F")" --data-binary @- "${postUrl}&u=$U&size=$S&part=$i"); echo "$R"; case "$R" in *'"ok":true'*) ;; *) break ;; esac; done`,
  ].join("; ");
  return { command, host: l.host, expiresAt: l.expiresAt };
}

/** This user's videos still kept (newest first). */
export async function listVideos(owner: number, origin: string, limit = 20) {
  const rows = await db.select().from(mediaVideos)
    .where(and(eq(mediaVideos.ownerUserId, owner), eq(mediaVideos.status, "ready"), gt(mediaVideos.expiresAt, now())))
    .orderBy(desc(mediaVideos.createdAt)).limit(limit);
  return rows.map((v) => ({
    id: v.id, name: v.name, mime: v.mime, size: v.size, url: videoUrl(origin, v.id),
    uploadedAt: new Date(v.createdAt * 1000).toISOString(), expiresAt: new Date(v.expiresAt * 1000).toISOString(),
  }));
}

/** Public URL of a video this user uploaded (refuses unknown / expired / someone else's). */
export async function videoUrlFor(owner: number, id: string, origin: string): Promise<string> {
  if (!VIDEO_ID_RE.test(id)) throw new AuthError("video_ids: id video không hợp lệ (lấy từ list_uploaded_videos)", 400);
  const [v] = await db.select({ id: mediaVideos.id }).from(mediaVideos)
    .where(and(eq(mediaVideos.id, id), eq(mediaVideos.ownerUserId, owner), eq(mediaVideos.status, "ready"), gt(mediaVideos.expiresAt, now())));
  if (!v) throw new AuthError("Không tìm thấy video (đã hết hạn 48 giờ, chưa tải xong hoặc không phải của bạn)", 400);
  return videoUrl(origin, id);
}

interface VideoStore { fetch(input: string, init?: RequestInit): Promise<Response> }

/** The `VIDEO_STORE` service binding (Cloudflare only). */
function getStore(): VideoStore | null {
  if (process.env.APP_RUNTIME !== "cloudflare") return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const cf = require("@opennextjs/cloudflare") as typeof import("@opennextjs/cloudflare");
    return (cf.getCloudflareContext().env as { VIDEO_STORE?: VideoStore }).VIDEO_STORE ?? null;
  } catch {
    return null;
  }
}

/** Delete one of this user's videos now: its bytes and its row, so the space is free again. */
export async function deleteVideo(owner: number, id: string, store = getStore()) {
  if (!VIDEO_ID_RE.test(id)) throw new AuthError("id video không hợp lệ (lấy từ list_uploaded_videos)", 400);
  const [v] = await db.select({ id: mediaVideos.id, name: mediaVideos.name, size: mediaVideos.size }).from(mediaVideos)
    .where(and(eq(mediaVideos.id, id), eq(mediaVideos.ownerUserId, owner)));
  if (!v) throw new AuthError("Không tìm thấy video", 404);
  if (!store) throw new AuthError("Xoá video chỉ chạy trên máy chủ Cloudflare", 503);
  // Not under /api/video*, the only paths worker-entry.js forwards: the public cannot call this.
  const res = await store.fetch(`https://video-store/internal/delete?id=${id}`, { method: "POST" }).catch(() => null);
  if (!res?.ok) throw new AuthError("Kho video đang lỗi, chưa xoá được. Thử lại sau.", 502);
  return { ok: true, id: v.id, name: v.name, freedBytes: v.size };
}
