import { DurableObject } from "cloudflare:workers";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import interBlack from "./fonts/Inter-Black.ttf";
import interExtraBold from "./fonts/Inter-ExtraBold.ttf";
import { coverGravity } from "./crop.js";
import { SIZE, renderOverlay } from "./overlay.js";

// The only places photos may come from (also checked on every redirect).
const HOSTS = new Set(["upload.wikimedia.org", "live.staticflickr.com"]);
const MAX_SOURCE = 15 * 1024 * 1024;
const TIMEOUT_MS = 25_000;
// 1×1 black PNG, stretched to the 1080×1080 canvas everything is drawn on.
const BLACK_PIXEL = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC"), (c) => c.charCodeAt(0));

class Refused extends Error {}
const fonts = [new Uint8Array(interBlack), new Uint8Array(interExtraBold)];
let ready;

function allowed(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  return u.protocol === "https:" && !u.port && !u.username && !u.password && HOSTS.has(u.hostname) ? u : null;
}

const stream = (bytes) => new Response(bytes).body;

function isPhoto(b) {
  const at = (i, ...v) => v.every((x, k) => b[i + k] === x);
  return at(0, 0xff, 0xd8, 0xff) || at(0, 0x89, 0x50, 0x4e, 0x47) || at(0, 0x47, 0x49, 0x46, 0x38)
    || (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50));
}

/** Download one photo: allowed hosts only, at most 15 MB, real image bytes. */
async function download(raw, userAgent) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = raw;
  let waits = 0;
  for (let hop = 0; hop < 4; hop++) {
    const u = allowed(url);
    if (!u) throw new Refused("Chỉ nhận link ảnh https từ upload.wikimedia.org hoặc live.staticflickr.com");
    let res;
    try { res = await fetch(u.href, { redirect: "manual", signal, headers: { "User-Agent": userAgent, Accept: "image/jpeg,image/png,image/webp,image/gif" } }); }
    catch { throw new Refused(`Không tải được ảnh từ ${u.hostname} (lỗi mạng hoặc quá lâu)`); }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      await res.body?.cancel();
      url = new URL(res.headers.get("location"), u).href;
      continue;
    }
    // Wikimedia throttles bursts: wait a little and ask again, twice at most.
    if ((res.status === 429 || res.status === 503) && waits < 2) {
      await res.body?.cancel();
      await new Promise((done) => setTimeout(done, 2000 * ++waits));
      hop--;
      continue;
    }
    if (res.status === 429) { await res.body?.cancel(); throw new Refused(`${u.hostname} đang giới hạn lượt tải — chờ khoảng 1 phút rồi thử lại`); }
    if (!res.ok || !res.body) { await res.body?.cancel(); throw new Refused(`Không tải được ảnh: ${u.hostname} trả về HTTP ${res.status}`); }
    const tooBig = () => new Refused(`Ảnh gốc quá lớn (tối đa ${MAX_SOURCE / 1024 / 1024} MB) — dùng bản thu nhỏ của ảnh`);
    if (Number(res.headers.get("content-length")) > MAX_SOURCE) { await res.body.cancel(); throw tooBig(); }
    const parts = [];
    let size = 0;
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_SOURCE) { await reader.cancel(); throw tooBig(); }
        parts.push(value);
      }
    } catch (e) {
      if (e instanceof Refused) throw e;
      throw new Refused(`Tải ảnh từ ${u.hostname} bị ngắt giữa chừng`);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { bytes.set(p, at); at += p.length; }
    if (!isPhoto(bytes)) throw new Refused("Link không phải ảnh JPG, PNG, GIF hoặc WebP");
    return bytes;
  }
  throw new Refused("Link ảnh chuyển hướng quá nhiều lần");
}

export class ImageComposer extends DurableObject {
  async fetch(req) {
    try {
      const spec = await req.json();
      const photos = await Promise.all(spec.photos.map((p) => download(p.url, this.env.USER_AGENT)));
      await (ready ??= initWasm(resvgWasm));
      const overlay = renderOverlay(Resvg, fonts, spec);

      const { IMAGES } = this.env;
      const width = SIZE / photos.length;
      let canvas = IMAGES.input(stream(BLACK_PIXEL)).transform({ width: SIZE, height: SIZE, fit: "cover" });
      for (const [i, bytes] of photos.entries()) {
        const gravity = coverGravity(await IMAGES.info(stream(bytes)), { width, height: SIZE }, spec.photos[i]);
        const photo = IMAGES.input(stream(bytes)).transform({ width, height: SIZE, fit: "cover", gravity });
        canvas = canvas.draw(photo, { left: i * width, top: 0 });
      }
      const result = await canvas.draw(IMAGES.input(stream(overlay)), { left: 0, top: 0 }).output({ format: "image/jpeg", quality: 92 });
      return new Response(result.image(), { headers: { "content-type": "image/jpeg" } });
    } catch (e) {
      if (e instanceof Refused) return Response.json({ error: e.message }, { status: 400 });
      console.error("compose failed", e?.code, e?.stack || String(e));
      const error = e?.code === 9422 || /9422/.test(String(e?.message))
        ? "Đã hết lượt xử lý ảnh miễn phí của Cloudflare Images trong tháng này"
        : "Không xử lý được ảnh (ảnh hỏng, quá nhiều điểm ảnh hoặc định dạng lạ)";
      return Response.json({ error }, { status: 422 });
    }
  }
}

export default {
  // A fresh object per image: nothing is stored, and images don't share one object's memory.
  fetch: (req, env) => env.COMPOSER.get(env.COMPOSER.newUniqueId()).fetch(req),
};
