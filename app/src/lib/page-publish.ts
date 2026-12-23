// "Đăng bài lên Trang": publish (or schedule) one post on many Facebook Pages with the saved Insight
// tokens that manage them. Each Page uses its own Page access token (from a user token, or the page
// token itself). A post is SENT ONCE: an unclear failure is reported, never retried — retrying a
// publish can post twice. Permission errors move on to the next token that manages the Page.

import { graphFetch, graphPost, parseGraphError } from "@/lib/facebook";
import { pageTokenFor, type ReachCandidate } from "@/lib/page-reach";

export interface PagePost {
  message: string;
  link?: string | null;
  /** Public image URLs (1 = photo post, 2–10 = one post with several photos). */
  imageUrls?: string[];
  /** Public video URL (not together with images). */
  videoUrl?: string | null;
  /** Unix seconds; empty = publish now. Facebook accepts 10 minutes to 30 days ahead. */
  scheduledAt?: number | null;
}
export type PublishResult = { ok: true; postId: string; via: string; scheduled: boolean } | { ok: false; error: string };

const isUrl = (s: unknown): s is string => typeof s === "string" && /^https?:\/\/\S+$/i.test(s.trim()) && s.length <= 2000;

/** Validate and normalize what the user asked to post. Throws a readable message. */
export function checkPost(raw: Record<string, unknown>, nowSec = Math.floor(Date.now() / 1000)): PagePost {
  const message = typeof raw.message === "string" ? raw.message.trim() : "";
  if (message.length > 63206) throw new Error("Nội dung quá dài (tối đa 63.206 ký tự)");
  const link = typeof raw.link === "string" && raw.link.trim() ? raw.link.trim() : null;
  if (link && !isUrl(link)) throw new Error("Link phải bắt đầu bằng http:// hoặc https://");
  const imageUrls = (Array.isArray(raw.imageUrls) ? raw.imageUrls : []).map((u) => String(u).trim()).filter(Boolean);
  if (imageUrls.length > 10) throw new Error("Tối đa 10 ảnh mỗi bài");
  const badImage: string | undefined = imageUrls.find((u) => !/^https?:\/\/\S+$/i.test(u) || u.length > 2000);
  if (badImage) throw new Error(`Link ảnh không hợp lệ: ${badImage.slice(0, 80)}`);
  const videoUrl = typeof raw.videoUrl === "string" && raw.videoUrl.trim() ? raw.videoUrl.trim() : null;
  if (videoUrl && !isUrl(videoUrl)) throw new Error("Link video phải bắt đầu bằng http:// hoặc https://");
  if (videoUrl && imageUrls.length) throw new Error("Một bài chỉ có ảnh hoặc video, không cả hai");
  if ((imageUrls.length || videoUrl) && link) throw new Error("Bài có ảnh/video thì đặt link trong nội dung");
  if (!message && !link && !imageUrls.length && !videoUrl) throw new Error("Bài đăng cần nội dung, link, ảnh hoặc video");
  let scheduledAt: number | null = null;
  if (raw.scheduledAt != null && raw.scheduledAt !== "") {
    scheduledAt = Math.floor(Number(raw.scheduledAt));
    if (!Number.isFinite(scheduledAt) || scheduledAt < nowSec + 600 || scheduledAt > nowSec + 30 * 86400) throw new Error("Giờ hẹn phải sau ít nhất 10 phút và trong vòng 30 ngày");
  }
  return { message, link, imageUrls, videoUrl, scheduledAt };
}

/** Graph calls one Page needs for this post (to keep a request under Workers' subrequest cap). */
export const callsPerPage = (p: PagePost) => 1 + ((p.imageUrls?.length ?? 0) > 1 ? (p.imageUrls!.length + 1) : 1);

/** Publish the post on one Page with one Page access token. */
async function publishWith(pageId: string, token: string, p: PagePost): Promise<string> {
  const when: Record<string, string> = p.scheduledAt ? { published: "false", scheduled_publish_time: String(p.scheduledAt) } : {};
  if (p.videoUrl) {
    const r = await graphPost<{ id: string }>(`/${pageId}/videos`, { file_url: p.videoUrl, description: p.message, ...when }, token);
    return r.id;
  }
  const images = p.imageUrls ?? [];
  if (images.length === 1) {
    const r = await graphPost<{ id: string; post_id?: string }>(`/${pageId}/photos`, { url: images[0], caption: p.message, ...when }, token);
    return r.post_id ?? r.id;
  }
  if (images.length > 1) {
    // Upload each photo unpublished, then one feed post that carries them all.
    const media: string[] = [];
    for (const url of images) {
      const r = await graphPost<{ id: string }>(`/${pageId}/photos`, { url, published: "false", ...(p.scheduledAt ? { temporary: "true" } : {}) }, token);
      media.push(r.id);
    }
    const attached: Record<string, string> = {};
    media.forEach((id, i) => { attached[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id }); });
    const r = await graphPost<{ id: string }>(`/${pageId}/feed`, { message: p.message, ...attached, ...when }, token);
    return r.id;
  }
  const r = await graphPost<{ id: string }>(`/${pageId}/feed`, { message: p.message, ...(p.link ? { link: p.link } : {}), ...when }, token);
  return r.id;
}

const isPermission = (e: unknown) => { const i = parseGraphError(e); return i.kind === "permission" || (i.code === 100 && i.subcode === 33) || i.code === 200 || i.code === 10; };
const isTokenDead = (e: unknown) => { const k = parseGraphError(e).kind; return k === "invalid" || k === "expired"; };

/** Publish on one Page, trying the tokens that manage it; the first one with permission posts. */
export async function publishToPage(pageId: string, candidates: ReachCandidate[], p: PagePost): Promise<PublishResult> {
  let lastError = "Không có token nào quản lý Trang này";
  for (const c of candidates) {
    let token: string;
    try { token = await pageTokenFor(c, pageId); }
    catch (e) { lastError = parseGraphError(e).message || "Token không quản lý Trang này"; continue; }
    try {
      const postId = await publishWith(pageId, token, p);
      return { ok: true, postId, via: c.label, scheduled: !!p.scheduledAt };
    } catch (e) {
      const info = parseGraphError(e);
      lastError = `${info.code ? `#${info.code} ` : ""}${info.message}`;
      // No permission / dead token: nothing was posted — another token may do it.
      if (isPermission(e) || isTokenDead(e)) continue;
      // Anything else may or may not have posted: stop here (never post twice).
      return { ok: false, error: lastError };
    }
  }
  return { ok: false, error: `Không đăng được: ${lastError}` };
}

/** Has Facebook received and encoded this Page video? With file_url it downloads on its own time, also
 *  for a scheduled post, so our copy may only be deleted once video_status is "ready". Read-only. */
export async function pageVideoStatus(pageId: string, videoId: string, candidates: ReachCandidate[]): Promise<{ ready: boolean; status: string }> {
  let status = "Không có token nào quản lý Trang này";
  for (const c of candidates) {
    try {
      const token = await pageTokenFor(c, pageId);
      const r = await graphFetch<{ status?: { video_status?: string } }>(`/${videoId}?fields=status`, token);
      status = r.status?.video_status ?? "không rõ";
      return { ready: status === "ready", status };
    } catch (e) { status = parseGraphError(e).message || "Không đọc được trạng thái"; }
  }
  return { ready: false, status };
}
