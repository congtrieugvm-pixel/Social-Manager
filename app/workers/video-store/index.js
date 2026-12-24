// Uploaded videos: receive in parts into R2, serve at a public unguessable URL, delete after 48 hours.
//   POST /api/video?t=<upload link token>&u=<upload name>&size=<file bytes>&part=<1…n>
//        body: that 32 MB part (the last one is shorter); header X-File-Name: optional
//        → { ok, part, parts } and, once every part is in, also { video: { id, url, … } }
//        Part 1 goes first; the others in any order, also at the same time. Sending a part again is
//        safe (same u = same video).
//   POST /internal/delete?id=<id>   from the main app only: delete a video before its 48 hours
//   GET / HEAD /api/video/<id>.mp4   (single Range supported) — what Facebook downloads
// The app lists videos from D1 (table media_videos, src/lib/video-store.ts). The bytes only stream
// through: a Free-plan request has 10 ms of CPU.

import { DurableObject } from "cloudflare:workers";
import { MAX_TOTAL_BYTES, MAX_VIDEO_BYTES, PART_BYTES, VIDEO_ID_RE, VIDEO_TTL } from "./limits.js";

const UPLOAD_TTL = 3 * 3600; // an unfinished upload is dropped this long after its last part
const now = () => Math.floor(Date.now() / 1000);
const MB = (n) => Math.round(n / 1024 / 1024);
const objectKey = (id) => `${id}.mp4`;

const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const refuse = (error, status = 400) => json({ error }, status);
const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

const sha256 = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const b64url = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The file name from the header: URI-encoded, or raw UTF-8 bytes as curl sends them. */
function fileName(raw) {
  let s = raw ?? "";
  try { s = decodeURIComponent(s); } catch { /* a plain name with a % in it */ }
  if (/[\u0080-\u00ff]/.test(s) && !/[^\u0000-\u00ff]/.test(s)) {
    try { s = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0))); } catch { /* really Latin-1 */ }
  }
  return s.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) || null;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      // Only the main app reaches this path (its binding; the owner is checked there): worker-entry.js
      // forwards nothing but /api/video*, and this Worker has no public URL.
      if (url.pathname === "/internal/delete") return req.method === "POST" ? await remove(env, url) : refuse("Chỉ nhận POST", 405);
      if (url.pathname === "/api/video") return req.method === "POST" ? await upload(req, env, url) : refuse("Chỉ nhận POST", 405);
      return await serve(req, env, url);
    } catch (e) {
      console.error("video", req.method, e?.stack ?? String(e));
      return refuse("Không xử lý được video. Hãy thử lại.", 500);
    }
  },
  async scheduled(_event, env) { await sweep(env); },
};

async function upload(req, env, url) {
  const q = url.searchParams;
  const token = q.get("t") ?? "";
  if (!/^sml_[A-Za-z0-9_-]{43}$/.test(token)) return refuse("Link tải video không hợp lệ", 401);
  const u = q.get("u") ?? "", size = Number(q.get("size")), part = Number(q.get("part"));
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(u)) return refuse("Thiếu tham số u");
  if (!Number.isSafeInteger(size) || size <= 0) return refuse("File rỗng hoặc sai tham số size");
  if (size > MAX_VIDEO_BYTES) return refuse(`Video quá lớn (${MB(size)} MB, tối đa ${MB(MAX_VIDEO_BYTES)} MB)`, 413);
  const parts = Math.ceil(size / PART_BYTES);
  if (!Number.isInteger(part) || part < 1 || part > parts) return refuse(`part phải từ 1 đến ${parts}`);
  const expected = part < parts ? PART_BYTES : size - (parts - 1) * PART_BYTES;
  const wrongLength = (got) => refuse(`Phần ${part} chỉ nhận được ${got}/${expected} byte — gửi lại phần này`);
  if (!req.body) return refuse("Phần tải lên rỗng");
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) !== expected) return wrongLength(declared);

  // From the secret link token, so the public URL cannot be guessed; the same u finds the same video.
  // Knowing the token of an upload already under way is enough: a slow one may outlive its 2-hour link.
  const id = b64url(await sha256(`${token}:${u}`));
  let v = await find(env, id), link = null;
  if (!v) {
    link = await env.DB.prepare("SELECT owner_user_id AS owner, expires_at AS exp FROM media_upload_links WHERE token_hash = ?")
      .bind(hex(await sha256(token))).first();
    if (!link || link.exp <= now()) return refuse("Link tải video đã hết hạn — lấy link mới", 401);
    if (part !== 1) return refuse("Gửi phần 1 trước");
  }
  if (v && (v.size !== size || !v.upload_id)) return refuse("u này đã dùng cho một file khác — đổi u");

  const done = (video) => json({ ok: true, part, parts, ...(video && { video: {
    id, url: `${url.origin}/api/video/${id}.mp4`, name: video.name, mime: video.mime, size: video.size,
    expiresAt: new Date(video.expires_at * 1000).toISOString(),
  } }) });
  if (v?.status === "ready") return done(v);

  let first = null, mime = null;
  if (part === 1) {
    // MP4 / MOV: "ftyp" at byte 4. Checked on the bytes, not on the file name.
    const reader = req.body.getReader({ mode: "byob" });
    first = (await reader.readAtLeast(Math.min(12, expected), new Uint8Array(4096))).value;
    const tag = first?.byteLength >= 12 ? String.fromCharCode(...first.subarray(4, 12)) : "";
    reader.releaseLock();
    if (!tag.startsWith("ftyp")) return refuseRead(req.body, "Chỉ nhận video MP4 hoặc MOV");
    mime = tag.slice(4) === "qt  " ? "video/quicktime" : "video/mp4";
    if (!v) {
      v = await reserve(env, { id, owner: link.owner, name: fileName(req.headers.get("x-file-name")), mime, size });
      if (!v) return refuseRead(req.body, "Kho video đã đầy — xoá bớt video cũ hoặc chờ video cũ tự xoá (48 giờ) rồi thử lại", 507);
    }
  }

  const multipart = env.BUCKET.resumeMultipartUpload(objectKey(id), v.upload_id);
  // Gives R2 the length it needs, and fails when the body is shorter or longer.
  const { readable, writable } = new FixedLengthStream(expected);
  const pump = async () => {
    if (first) { const w = writable.getWriter(); await w.write(first); w.releaseLock(); }
    await req.body.pipeTo(writable);
  };
  const [sent, stored] = await Promise.allSettled([pump(), multipart.uploadPart(part, readable)]);
  if (sent.status === "rejected" || stored.status === "rejected") {
    const ready = await finish(env, v); // the last answer got lost: this upload is already complete
    if (ready) return done(ready);
    console.error("part", part, String(sent.reason ?? ""), String(stored.reason ?? ""));
    return refuse(`Phần ${part} chưa tải xong — gửi lại phần này`, 503);
  }
  const [, , have] = await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO media_video_parts (video_id, part, etag) VALUES (?, ?, ?)").bind(id, part, stored.value.etag),
    env.DB.prepare("UPDATE media_videos SET expires_at = ? WHERE id = ? AND status = 'uploading'").bind(now() + UPLOAD_TTL, id),
    env.DB.prepare("SELECT part AS partNumber, etag FROM media_video_parts WHERE video_id = ? ORDER BY part").bind(id),
  ]);
  if (have.results.length < parts) return done(null);

  // Two last parts arriving together both get here: one completes, the other finds the finished file.
  const failed = await multipart.complete(have.results).then(() => null, (e) => e);
  for (let i = 0; i < (failed ? 6 : 1); i++) {
    if (i) await new Promise((r) => setTimeout(r, 500));
    const ready = await finish(env, v);
    if (ready) return done(ready);
  }
  console.error("complete", String(failed));
  return refuse("Chưa ghép được video — gửi lại phần này", 503);
}

const find = (env, id) => env.DB.prepare("SELECT * FROM media_videos WHERE id = ?").bind(id).first();

/** Refuse a part whose first bytes were already read. The rest is read and thrown away first: stopping
 *  half-way drops the connection, and the client never sees the reason. */
async function refuseRead(body, error, status) {
  const reader = body.getReader({ mode: "byob" });
  for (let buffer = new ArrayBuffer(1024 * 1024); ;) {
    const { value, done } = await reader.readAtLeast(buffer.byteLength, new Uint8Array(buffer));
    if (done || !value?.byteLength) return refuse(error, status);
    buffer = value.buffer;
  }
}

/** Take the space and open the upload in R2; null when the store is full. One statement checks and
 *  takes the space, so parallel uploads cannot pass the limit together. */
async function reserve(env, m) {
  await sweep(env);
  const t = now();
  const multipart = await env.BUCKET.createMultipartUpload(objectKey(m.id));
  await env.DB.prepare(
    `INSERT INTO media_videos (id, owner_user_id, name, mime, size, status, created_at, expires_at, upload_id)
     SELECT ?1, ?2, ?3, ?4, ?5, 'uploading', ?6, ?7, ?8
     WHERE (SELECT coalesce(sum(size), 0) FROM media_videos WHERE upload_id IS NOT NULL) + ?5 <= ?9
     ON CONFLICT(id) DO NOTHING`,
  ).bind(m.id, m.owner, m.name, m.mime, m.size, t, t + UPLOAD_TTL, multipart.uploadId, MAX_TOTAL_BYTES).run();
  const v = await find(env, m.id);
  if (v?.upload_id !== multipart.uploadId) await multipart.abort().catch(() => {});
  return v;
}

/** Mark the video ready when its whole file is in R2; null when it is not. */
async function finish(env, v) {
  const file = await env.BUCKET.head(objectKey(v.id));
  if (file?.size !== v.size) return null;
  await env.DB.batch([
    env.DB.prepare("UPDATE media_videos SET status = 'ready', expires_at = ? WHERE id = ? AND status = 'uploading'").bind(now() + VIDEO_TTL, v.id),
    env.DB.prepare("DELETE FROM media_video_parts WHERE video_id = ?").bind(v.id),
  ]);
  return find(env, v.id);
}

async function serve(req, env, url) {
  if (req.method !== "GET" && req.method !== "HEAD") return refuse("Method not allowed", 405);
  const id = url.pathname.slice("/api/video/".length).replace(/\.mp4$/, "");
  if (!VIDEO_ID_RE.test(id)) return notFound();
  const v = await env.DB.prepare("SELECT mime, size, upload_id FROM media_videos WHERE id = ? AND status = 'ready' AND expires_at > ?").bind(id, now()).first();
  if (!v) return notFound();

  let start = 0, end = v.size - 1, status = 200;
  const headers = {
    "Content-Type": v.mime, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=3600",
    "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'", "Content-Disposition": "inline",
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec((req.headers.get("range") ?? "").trim());
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
    else start = Math.max(0, v.size - Number(range[2]));
    if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${v.size}` } });
    status = 206;
    headers["Content-Range"] = `bytes ${start}-${end}/${v.size}`;
  }
  if (req.method === "HEAD") return new Response(null, { status, headers: { ...headers, "Content-Length": String(end - start + 1) } });
  const res = v.upload_id
    ? await env.BUCKET.get(objectKey(id), { range: { offset: start, length: end - start + 1 } })
    : await env.VIDEOS.get(env.VIDEOS.idFromName(id)).fetch(`https://video/?start=${start}&end=${end}`);
  if (!res?.body) return notFound();
  return new Response(res.body, { status, headers });
}

async function remove(env, url) {
  const id = url.searchParams.get("id") ?? "";
  if (!VIDEO_ID_RE.test(id)) return refuse("id không hợp lệ");
  const v = await find(env, id);
  if (v) await drop(env, v);
  return json({ ok: true });
}

/** Delete one video: the file first, then its row — the space counts as used until the file is gone. */
async function drop(env, v) {
  if (v.upload_id) {
    if (v.status !== "ready") await env.BUCKET.resumeMultipartUpload(objectKey(v.id), v.upload_id).abort().catch(() => {});
    await env.BUCKET.delete(objectKey(v.id));
  } else await env.VIDEOS.get(env.VIDEOS.idFromName(v.id)).fetch("https://video/", { method: "DELETE" });
  await env.DB.batch([
    env.DB.prepare("DELETE FROM media_video_parts WHERE video_id = ?").bind(v.id),
    env.DB.prepare("DELETE FROM media_videos WHERE id = ?").bind(v.id),
  ]);
}

/** Delete expired videos and abandoned uploads (older videos delete themselves, see VideoObject). */
async function sweep(env) {
  const { results } = await env.DB.prepare("SELECT * FROM media_videos WHERE expires_at <= ? AND upload_id IS NOT NULL LIMIT 20").bind(now()).all();
  for (const v of results) await drop(env, v).catch((e) => console.error("sweep", v.id, String(e)));
}

const PIECE = 1024 * 1024; // one SQLite row

/** A video uploaded before R2: its bytes in 1 MB rows. Only read and deleted now. Remove this class
 *  (with a deleted_classes migration) once the last one has expired, 48 h after the move to R2. */
export class VideoObject extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.sql = ctx.storage.sql; }

  /** What this object holds, or null when empty (reading must not create tables). */
  meta() {
    if (!this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").toArray().length) return null;
    return this.sql.exec("SELECT * FROM meta").toArray()[0] ?? null;
  }

  async fetch(req) {
    if (req.method === "DELETE") {
      await this.ctx.storage.deleteAlarm();
      await this.alarm();
      return json({ ok: true });
    }
    const q = new URL(req.url).searchParams;
    return this.send(Number(q.get("start")), Number(q.get("end")));
  }

  send(start, end) {
    if (!this.meta()?.ready) return new Response(null, { status: 404 });
    const { readable, writable } = new FixedLengthStream(end - start + 1);
    const pump = async () => {
      const w = writable.getWriter();
      try {
        for (let seq = Math.floor(start / PIECE); seq * PIECE <= end; seq++) {
          const data = new Uint8Array(this.sql.exec("SELECT data FROM pieces WHERE seq = ?", seq).one().data);
          await w.write(data.subarray(Math.max(0, start - seq * PIECE), Math.min(data.byteLength, end - seq * PIECE + 1)));
        }
        await w.close();
      } catch (e) { await w.abort(e).catch(() => {}); } // usually: the client stopped downloading
    };
    this.ctx.waitUntil(pump());
    return new Response(readable);
  }

  /** 48 hours after the upload: delete everything. */
  async alarm() {
    const id = this.meta()?.id;
    if (id) await this.env.DB.prepare("DELETE FROM media_videos WHERE id = ?").bind(id).run();
    await this.ctx.storage.deleteAll();
  }
}
