// Browser side of "Tải video lên": cut the file into parts and send them to /api/video, a few at a
// time. Each part is retried on its own, so a dropped connection does not restart a big upload.

export interface UploadedVideo { id: string; name: string | null; mime: string; size: number; url: string; expiresAt: string }

const PARALLEL = 3;
const TRIES = 6;

interface PartReply { ok?: boolean; error?: string; video?: UploadedVideo }

/** One part over XMLHttpRequest (fetch cannot report upload progress). */
function sendPart(url: string, body: Blob, name: string, signal: AbortSignal, onSent: (bytes: number) => void) {
  return new Promise<{ status: number; data: PartReply }>((ok, fail) => {
    if (signal.aborted) return fail(new DOMException("Đã huỷ", "AbortError"));
    const x = new XMLHttpRequest();
    const abort = () => x.abort();
    signal.addEventListener("abort", abort);
    x.open("POST", url);
    x.setRequestHeader("content-type", "application/octet-stream");
    x.setRequestHeader("x-file-name", encodeURIComponent(name.slice(0, 200)));
    x.upload.onprogress = (e) => onSent(Math.min(e.loaded, body.size));
    x.onload = () => {
      let data: PartReply = {};
      try { data = JSON.parse(x.responseText) as PartReply; } catch { /* an error page */ }
      ok({ status: x.status, data });
    };
    x.onerror = () => ok({ status: 0, data: {} });
    x.onabort = () => fail(new DOMException("Đã huỷ", "AbortError"));
    x.onloadend = () => signal.removeEventListener("abort", abort);
    x.send(body);
  });
}

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((ok) => {
  const t = setTimeout(ok, ms);
  signal.addEventListener("abort", () => { clearTimeout(t); ok(); }, { once: true });
});

export const deleteUploadedVideo = (id: string) => fetch(`/api/media/videos?id=${encodeURIComponent(id)}`, { method: "DELETE", cache: "no-store" });

/** Upload one MP4 / MOV. Throws a readable error, or an AbortError when cancelled. */
export async function uploadVideo(file: File, signal: AbortSignal, onProgress: (sentBytes: number) => void): Promise<UploadedVideo> {
  // The Worker checks this too; asking here first saves sending 32 MB to be refused.
  if (await file.slice(4, 8).text() !== "ftyp") throw new Error("Không phải video MP4 hoặc MOV");
  const res = await fetch("/api/media/videos", { method: "POST", cache: "no-store", signal });
  const link = await res.json().catch(() => ({})) as { id?: string; uploadUrl?: string; partBytes?: number; maxBytes?: number; error?: string };
  if (!res.ok || !link.id || !link.uploadUrl || !link.partBytes || !link.maxBytes) throw new Error(link.error ?? `Lỗi máy chủ (HTTP ${res.status})`);
  const { id, uploadUrl, partBytes, maxBytes } = link;
  if (file.size > maxBytes) throw new Error(`Video quá lớn (tối đa ${maxBytes / 1024 ** 3} GB)`);

  const parts = Math.ceil(file.size / partBytes);
  const sent = new Array<number>(parts).fill(0);
  const report = (part: number, bytes: number) => { sent[part - 1] = bytes; onProgress(sent.reduce((a, b) => a + b, 0)); };
  // Stops the other parts when one fails for good.
  const stop = new AbortController();
  const cancel = () => stop.abort();
  signal.addEventListener("abort", cancel);
  let video: UploadedVideo | undefined;

  const send = async (part: number) => {
    const body = file.slice((part - 1) * partBytes, part * partBytes);
    for (let attempt = 1; ; attempt++) {
      const r = await sendPart(`${uploadUrl}&size=${file.size}&part=${part}`, body, file.name, stop.signal, (n) => report(part, n));
      if (r.data.ok) { video = r.data.video ?? video; report(part, body.size); return; }
      const retry = r.status === 0 || r.status === 429 || (r.status >= 500 && r.status !== 507); // 507 = the store is full
      if (!retry || attempt >= TRIES) throw new Error(r.data.error ?? (r.status ? `Lỗi máy chủ (HTTP ${r.status})` : "Mất kết nối khi tải video"));
      report(part, 0);
      await wait(Math.min(30_000, 1000 * 2 ** attempt), stop.signal);
    }
  };
  try {
    await send(1); // the server checks the file type and takes the space on this one
    let next = 2;
    await Promise.all(Array.from({ length: PARALLEL }, async () => { while (next <= parts) await send(next++); }));
    if (!video) throw new Error("Máy chủ chưa ghép được video. Hãy tải lại.");
    return video;
  } catch (e) {
    stop.abort();
    void deleteUploadedVideo(id).catch(() => undefined); // give the space back
    throw e;
  } finally { signal.removeEventListener("abort", cancel); }
}
