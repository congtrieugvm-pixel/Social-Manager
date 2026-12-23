// Uploaded videos: receive in parts, serve at a public unguessable URL, delete after 48 hours.
//   POST /api/video?t=<upload link token>&u=<upload name>&size=<file bytes>&part=<1…n>
//        body: that 32 MB part (the last one is shorter); header X-File-Name: optional
//        → { ok, part, parts } and, once every part is in, also { video: { id, url, … } }
//        Sending a part again is safe (same u = same video).
//   POST /internal/delete?id=<id>   from the main app only: delete a video before its 48 hours
//   GET / HEAD /api/video/<id>.mp4   (single Range supported) — what Facebook downloads
// The app lists videos from D1 (table media_videos, src/lib/video-store.ts).

import { DurableObject } from "cloudflare:workers";
import { MAX_TOTAL_BYTES, MAX_VIDEO_BYTES, PART_BYTES, VIDEO_ID_RE, VIDEO_TTL } from "./limits.js";

const PIECE = 1024 * 1024; // one SQLite row
const UPLOAD_TTL = 3 * 3600; // an unfinished upload is dropped after this
const now = () => Math.floor(Date.now() / 1000);
const MB = (n) => Math.round(n / 1024 / 1024);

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
};

async function upload(req, env, url) {
  const q = url.searchParams;
  const token = q.get("t") ?? "";
  if (!/^sml_[A-Za-z0-9_-]{43}$/.test(token)) return refuse("Link tải video không hợp lệ", 401);
  const link = await env.DB.prepare("SELECT owner_user_id AS owner, expires_at AS exp FROM media_upload_links WHERE token_hash = ?")
    .bind(hex(await sha256(token))).first();
  if (!link || link.exp <= now()) return refuse("Link tải video đã hết hạn — gọi lại create_video_upload_link", 401);

  const u = q.get("u") ?? "", size = Number(q.get("size")), part = Number(q.get("part"));
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(u)) return refuse("Thiếu tham số u");
  if (!Number.isSafeInteger(size) || size <= 0) return refuse("File rỗng hoặc sai tham số size");
  if (size > MAX_VIDEO_BYTES) return refuse(`Video quá lớn (${MB(size)} MB, tối đa ${MB(MAX_VIDEO_BYTES)} MB)`, 413);
  const parts = Math.ceil(size / PART_BYTES);
  if (!Number.isInteger(part) || part < 1 || part > parts) return refuse(`part phải từ 1 đến ${parts}`);
  if (!req.body) return refuse("Phần tải lên rỗng");

  // From the secret link token, so the public URL cannot be guessed; the same u finds the same video.
  const id = b64url(await sha256(`${token}:${u}`));
  const res = await env.VIDEOS.get(env.VIDEOS.idFromName(id)).fetch("https://video/", {
    method: "POST", body: req.body,
    headers: { "x-meta": encodeURIComponent(JSON.stringify({ id, owner: link.owner, size, part, name: fileName(req.headers.get("x-file-name")) })) },
  });
  const out = await res.json();
  if (out.video) out.video.url = `${url.origin}/api/video/${id}.mp4`;
  return json(out, res.status);
}

async function serve(req, env, url) {
  if (req.method !== "GET" && req.method !== "HEAD") return refuse("Method not allowed", 405);
  const id = url.pathname.slice("/api/video/".length).replace(/\.mp4$/, "");
  if (!VIDEO_ID_RE.test(id)) return notFound();
  const v = await env.DB.prepare("SELECT mime, size FROM media_videos WHERE id = ? AND status = 'ready' AND expires_at > ?").bind(id, now()).first();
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
  const res = await env.VIDEOS.get(env.VIDEOS.idFromName(id)).fetch(`https://video/?start=${start}&end=${end}`);
  if (!res.ok) return notFound();
  return new Response(res.body, { status, headers });
}

async function remove(env, url) {
  const id = url.searchParams.get("id") ?? "";
  if (!VIDEO_ID_RE.test(id)) return refuse("id không hợp lệ");
  await env.VIDEOS.get(env.VIDEOS.idFromName(id)).fetch("https://video/", { method: "DELETE" });
  // Also when the object was already empty: the row must not keep the space.
  await env.DB.prepare("DELETE FROM media_videos WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

/** One video: its bytes in 1 MB rows. */
export class VideoObject extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.sql = ctx.storage.sql; }

  /** What this object holds, or null before the first part (reading must not create tables). */
  meta() {
    if (!this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").toArray().length) return null;
    return this.sql.exec("SELECT * FROM meta").toArray()[0] ?? null;
  }

  async fetch(req) {
    if (req.method === "POST") return this.receive(req, JSON.parse(decodeURIComponent(req.headers.get("x-meta"))));
    if (req.method === "DELETE") {
      await this.ctx.storage.deleteAlarm();
      await this.alarm();
      return json({ ok: true });
    }
    const q = new URL(req.url).searchParams;
    return this.send(Number(q.get("start")), Number(q.get("end")));
  }

  async receive(req, m) {
    let meta = this.meta();
    if (!meta) {
      const refused = await this.reserve(m);
      if (refused) return refused;
      meta = this.meta();
    }
    if (meta.size !== m.size) return refuse("u này đã dùng cho một file khác — đổi u");
    const parts = Math.ceil(m.size / PART_BYTES);
    if (!meta.ready) {
      const bad = await this.store(req.body, m, parts);
      if (bad) return bad;
      const have = this.sql.exec("SELECT count(*) AS n FROM parts").one().n;
      if (have < parts) return json({ ok: true, part: m.part, parts });
      meta = await this.finish(m);
    }
    return json({ ok: true, part: m.part, parts, video: {
      id: m.id, url: "", name: meta.name, mime: meta.mime, size: meta.size, expiresAt: new Date(meta.expires_at * 1000).toISOString(),
    } });
  }

  /** Take the space in D1 (all in one statement, so parallel uploads cannot pass the limit together). */
  async reserve(m) {
    const t = now(), exp = t + UPLOAD_TTL;
    const r = await this.env.DB.prepare(
      `INSERT INTO media_videos (id, owner_user_id, name, mime, size, status, created_at, expires_at)
       SELECT ?1, ?2, ?3, 'video/mp4', ?4, 'uploading', ?5, ?6
       WHERE (SELECT coalesce(sum(size), 0) FROM media_videos WHERE id <> ?1) + ?4 <= ?7
       ON CONFLICT(id) DO UPDATE SET expires_at = excluded.expires_at`,
    ).bind(m.id, m.owner, m.name, m.size, t, exp, MAX_TOTAL_BYTES).run();
    if (!r.meta.changes) return refuse("Kho video đã đầy — chờ video cũ tự xoá (48 giờ) rồi thử lại", 429);
    await this.ctx.storage.setAlarm(exp * 1000);
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta (id TEXT PRIMARY KEY, name TEXT, mime TEXT, size INTEGER, ready INTEGER, expires_at INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS parts (part INTEGER PRIMARY KEY)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS pieces (seq INTEGER PRIMARY KEY, data BLOB NOT NULL)");
    this.sql.exec("INSERT OR IGNORE INTO meta VALUES (?, ?, 'video/mp4', ?, 0, ?)", m.id, m.name, m.size, exp);
    return null;
  }

  async store(body, m, parts) {
    const expected = m.part < parts ? PART_BYTES : m.size - (parts - 1) * PART_BYTES;
    const first = ((m.part - 1) * PART_BYTES) / PIECE;
    const reader = body.getReader({ mode: "byob" });
    let got = 0;
    for (let i = 0; ; i++) {
      const { value, done } = await reader.readAtLeast(PIECE, new Uint8Array(PIECE));
      if (done || !value?.byteLength) break;
      got += value.byteLength;
      if (got > expected) { await reader.cancel().catch(() => {}); return refuse(`Phần ${m.part} dài hơn ${expected} byte`); }
      if (m.part === 1 && i === 0) {
        // MP4 / MOV: "ftyp" at byte 4. Checked on the bytes, not on the file name.
        const tag = value.byteLength >= 12 ? String.fromCharCode(...value.subarray(4, 12)) : "";
        if (!tag.startsWith("ftyp")) { await reader.cancel().catch(() => {}); return refuse("Chỉ nhận video MP4 hoặc MOV"); }
        this.sql.exec("UPDATE meta SET mime = ?", tag.slice(4) === "qt  " ? "video/quicktime" : "video/mp4");
      }
      this.sql.exec("INSERT OR REPLACE INTO pieces (seq, data) VALUES (?, ?)", first + i, value);
    }
    if (got !== expected) return refuse(`Phần ${m.part} chỉ nhận được ${got}/${expected} byte — gửi lại phần này`);
    this.sql.exec("INSERT OR IGNORE INTO parts (part) VALUES (?)", m.part);
    return null;
  }

  async finish(m) {
    const exp = now() + VIDEO_TTL;
    const meta = this.meta();
    await this.env.DB.prepare("UPDATE media_videos SET status = 'ready', mime = ?, expires_at = ? WHERE id = ?").bind(meta.mime, exp, m.id).run();
    await this.ctx.storage.setAlarm(exp * 1000);
    this.sql.exec("UPDATE meta SET ready = 1, expires_at = ?", exp);
    return this.meta();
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

  /** 48 hours after the upload (or 3 hours after an upload that never finished): delete everything. */
  async alarm() {
    const id = this.meta()?.id;
    if (id) await this.env.DB.prepare("DELETE FROM media_videos WHERE id = ?").bind(id).run();
    await this.ctx.storage.deleteAll();
  }
}
