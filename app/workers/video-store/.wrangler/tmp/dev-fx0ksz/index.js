var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// index.js
import { DurableObject } from "cloudflare:workers";

// limits.js
var PART_BYTES = 32 * 1024 * 1024;
var MAX_VIDEO_BYTES = 500 * 1024 * 1024;
var MAX_TOTAL_BYTES = 45e8;
var VIDEO_TTL = 48 * 3600;
var VIDEO_ID_RE = /^[A-Za-z0-9_-]{43}$/;

// index.js
var PIECE = 1024 * 1024;
var UPLOAD_TTL = 3 * 3600;
var now = /* @__PURE__ */ __name(() => Math.floor(Date.now() / 1e3), "now");
var MB = /* @__PURE__ */ __name((n) => Math.round(n / 1024 / 1024), "MB");
var json = /* @__PURE__ */ __name((body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } }), "json");
var refuse = /* @__PURE__ */ __name((error, status = 400) => json({ error }, status), "refuse");
var notFound = /* @__PURE__ */ __name(() => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } }), "notFound");
var sha256 = /* @__PURE__ */ __name(async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), "sha256");
var hex = /* @__PURE__ */ __name((b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join(""), "hex");
var b64url = /* @__PURE__ */ __name((b) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), "b64url");
function fileName(raw) {
  let s = raw ?? "";
  try {
    s = decodeURIComponent(s);
  } catch {
  }
  if (/[\u0080-\u00ff]/.test(s) && !/[^\u0000-\u00ff]/.test(s)) {
    try {
      s = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
    } catch {
    }
  }
  return s.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) || null;
}
__name(fileName, "fileName");
var index_default = {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname === "/api/video") return req.method === "POST" ? await upload(req, env, url) : refuse("Ch\u1EC9 nh\u1EADn POST", 405);
      return await serve(req, env, url);
    } catch (e) {
      console.error("video", req.method, e?.stack ?? String(e));
      return refuse("Kh\xF4ng x\u1EED l\xFD \u0111\u01B0\u1EE3c video. H\xE3y th\u1EED l\u1EA1i.", 500);
    }
  }
};
async function upload(req, env, url) {
  const q = url.searchParams;
  const token = q.get("t") ?? "";
  if (!/^sml_[A-Za-z0-9_-]{43}$/.test(token)) return refuse("Link t\u1EA3i video kh\xF4ng h\u1EE3p l\u1EC7", 401);
  const link = await env.DB.prepare("SELECT owner_user_id AS owner, expires_at AS exp FROM media_upload_links WHERE token_hash = ?").bind(hex(await sha256(token))).first();
  if (!link || link.exp <= now()) return refuse("Link t\u1EA3i video \u0111\xE3 h\u1EBFt h\u1EA1n \u2014 g\u1ECDi l\u1EA1i create_video_upload_link", 401);
  const u = q.get("u") ?? "", size = Number(q.get("size")), part = Number(q.get("part"));
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(u)) return refuse("Thi\u1EBFu tham s\u1ED1 u");
  if (!Number.isSafeInteger(size) || size <= 0) return refuse("File r\u1ED7ng ho\u1EB7c sai tham s\u1ED1 size");
  if (size > MAX_VIDEO_BYTES) return refuse(`Video qu\xE1 l\u1EDBn (${MB(size)} MB, t\u1ED1i \u0111a ${MB(MAX_VIDEO_BYTES)} MB)`, 413);
  const parts = Math.ceil(size / PART_BYTES);
  if (!Number.isInteger(part) || part < 1 || part > parts) return refuse(`part ph\u1EA3i t\u1EEB 1 \u0111\u1EBFn ${parts}`);
  if (!req.body) return refuse("Ph\u1EA7n t\u1EA3i l\xEAn r\u1ED7ng");
  const id = b64url(await sha256(`${token}:${u}`));
  const res = await env.VIDEOS.get(env.VIDEOS.idFromName(id)).fetch("https://video/", {
    method: "POST",
    body: req.body,
    headers: { "x-meta": encodeURIComponent(JSON.stringify({ id, owner: link.owner, size, part, name: fileName(req.headers.get("x-file-name")) })) }
  });
  const out = await res.json();
  if (out.video) out.video.url = `${url.origin}/api/video/${id}.mp4`;
  return json(out, res.status);
}
__name(upload, "upload");
async function serve(req, env, url) {
  if (req.method !== "GET" && req.method !== "HEAD") return refuse("Method not allowed", 405);
  const id = url.pathname.slice("/api/video/".length).replace(/\.mp4$/, "");
  if (!VIDEO_ID_RE.test(id)) return notFound();
  const v = await env.DB.prepare("SELECT mime, size FROM media_videos WHERE id = ? AND status = 'ready' AND expires_at > ?").bind(id, now()).first();
  if (!v) return notFound();
  let start = 0, end = v.size - 1, status = 200;
  const headers = {
    "Content-Type": v.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'",
    "Content-Disposition": "inline"
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec((req.headers.get("range") ?? "").trim());
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else start = Math.max(0, v.size - Number(range[2]));
    if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${v.size}` } });
    status = 206;
    headers["Content-Range"] = `bytes ${start}-${end}/${v.size}`;
  }
  if (req.method === "HEAD") return new Response(null, { status, headers: { ...headers, "Content-Length": String(end - start + 1) } });
  const res = await env.VIDEOS.get(env.VIDEOS.idFromName(id)).fetch(`https://video/?start=${start}&end=${end}`);
  if (!res.ok) return notFound();
  return new Response(res.body, { status, headers });
}
__name(serve, "serve");
var VideoObject = class extends DurableObject {
  static {
    __name(this, "VideoObject");
  }
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
  }
  /** What this object holds, or null before the first part (reading must not create tables). */
  meta() {
    if (!this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").toArray().length) return null;
    return this.sql.exec("SELECT * FROM meta").toArray()[0] ?? null;
  }
  async fetch(req) {
    if (req.method === "POST") return this.receive(req, JSON.parse(decodeURIComponent(req.headers.get("x-meta"))));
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
    if (meta.size !== m.size) return refuse("u n\xE0y \u0111\xE3 d\xF9ng cho m\u1ED9t file kh\xE1c \u2014 \u0111\u1ED5i u");
    const parts = Math.ceil(m.size / PART_BYTES);
    if (!meta.ready) {
      const bad = await this.store(req.body, m, parts);
      if (bad) return bad;
      const have = this.sql.exec("SELECT count(*) AS n FROM parts").one().n;
      if (have < parts) return json({ ok: true, part: m.part, parts });
      meta = await this.finish(m);
    }
    return json({ ok: true, part: m.part, parts, video: {
      id: m.id,
      url: "",
      name: meta.name,
      mime: meta.mime,
      size: meta.size,
      expiresAt: new Date(meta.expires_at * 1e3).toISOString()
    } });
  }
  /** Take the space in D1 (all in one statement, so parallel uploads cannot pass the limit together). */
  async reserve(m) {
    const t = now(), exp = t + UPLOAD_TTL;
    const r = await this.env.DB.prepare(
      `INSERT INTO media_videos (id, owner_user_id, name, mime, size, status, created_at, expires_at)
       SELECT ?1, ?2, ?3, 'video/mp4', ?4, 'uploading', ?5, ?6
       WHERE (SELECT coalesce(sum(size), 0) FROM media_videos WHERE id <> ?1) + ?4 <= ?7
       ON CONFLICT(id) DO UPDATE SET expires_at = excluded.expires_at`
    ).bind(m.id, m.owner, m.name, m.size, t, exp, MAX_TOTAL_BYTES).run();
    if (!r.meta.changes) return refuse("Kho video \u0111\xE3 \u0111\u1EA7y \u2014 ch\u1EDD video c\u0169 t\u1EF1 xo\xE1 (48 gi\u1EDD) r\u1ED3i th\u1EED l\u1EA1i", 429);
    await this.ctx.storage.setAlarm(exp * 1e3);
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta (id TEXT PRIMARY KEY, name TEXT, mime TEXT, size INTEGER, ready INTEGER, expires_at INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS parts (part INTEGER PRIMARY KEY)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS pieces (seq INTEGER PRIMARY KEY, data BLOB NOT NULL)");
    this.sql.exec("INSERT OR IGNORE INTO meta VALUES (?, ?, 'video/mp4', ?, 0, ?)", m.id, m.name, m.size, exp);
    return null;
  }
  async store(body, m, parts) {
    const expected = m.part < parts ? PART_BYTES : m.size - (parts - 1) * PART_BYTES;
    const first = (m.part - 1) * PART_BYTES / PIECE;
    const reader = body.getReader({ mode: "byob" });
    let got = 0;
    for (let i = 0; ; i++) {
      const { value, done } = await reader.readAtLeast(PIECE, new Uint8Array(PIECE));
      if (done || !value?.byteLength) break;
      got += value.byteLength;
      if (got > expected) {
        await reader.cancel().catch(() => {
        });
        return refuse(`Ph\u1EA7n ${m.part} d\xE0i h\u01A1n ${expected} byte`);
      }
      if (m.part === 1 && i === 0) {
        const tag = value.byteLength >= 12 ? String.fromCharCode(...value.subarray(4, 12)) : "";
        if (!tag.startsWith("ftyp")) {
          await reader.cancel().catch(() => {
          });
          return refuse("Ch\u1EC9 nh\u1EADn video MP4 ho\u1EB7c MOV");
        }
        this.sql.exec("UPDATE meta SET mime = ?", tag.slice(4) === "qt  " ? "video/quicktime" : "video/mp4");
      }
      this.sql.exec("INSERT OR REPLACE INTO pieces (seq, data) VALUES (?, ?)", first + i, value);
    }
    if (got !== expected) return refuse(`Ph\u1EA7n ${m.part} ch\u1EC9 nh\u1EADn \u0111\u01B0\u1EE3c ${got}/${expected} byte \u2014 g\u1EEDi l\u1EA1i ph\u1EA7n n\xE0y`);
    this.sql.exec("INSERT OR IGNORE INTO parts (part) VALUES (?)", m.part);
    return null;
  }
  async finish(m) {
    const exp = now() + VIDEO_TTL;
    const meta = this.meta();
    await this.env.DB.prepare("UPDATE media_videos SET status = 'ready', mime = ?, expires_at = ? WHERE id = ?").bind(meta.mime, exp, m.id).run();
    await this.ctx.storage.setAlarm(exp * 1e3);
    this.sql.exec("UPDATE meta SET ready = 1, expires_at = ?", exp);
    return this.meta();
  }
  send(start, end) {
    if (!this.meta()?.ready) return new Response(null, { status: 404 });
    const { readable, writable } = new FixedLengthStream(end - start + 1);
    const pump = /* @__PURE__ */ __name(async () => {
      const w = writable.getWriter();
      try {
        for (let seq = Math.floor(start / PIECE); seq * PIECE <= end; seq++) {
          const data = new Uint8Array(this.sql.exec("SELECT data FROM pieces WHERE seq = ?", seq).one().data);
          await w.write(data.subarray(Math.max(0, start - seq * PIECE), Math.min(data.byteLength, end - seq * PIECE + 1)));
        }
        await w.close();
      } catch (e) {
        await w.abort(e).catch(() => {
        });
      }
    }, "pump");
    this.ctx.waitUntil(pump());
    return new Response(readable);
  }
  /** 48 hours after the upload (or 3 hours after an upload that never finished): delete everything. */
  async alarm() {
    const id = this.meta()?.id;
    if (id) await this.env.DB.prepare("DELETE FROM media_videos WHERE id = ?").bind(id).run();
    await this.ctx.storage.deleteAll();
  }
};

// ../../node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// ../../node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    return Response.json(error, {
      status: 500,
      headers: { "MF-Experimental-Error-Stack": "true" }
    });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-dGUcxs/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = index_default;

// ../../node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-dGUcxs/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  VideoObject,
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=index.js.map
