// Delete posts on a Facebook Page. A post still waiting in the schedule is deleted as asked; one that
// is already public goes only when the caller says so (`published`): between asking and deleting, a
// scheduled post may have gone live. Deleting cannot be undone, so the answer carries what was deleted.

import { graphDelete, graphFetch, isAbuseError, parseGraphError } from "@/lib/facebook";
import { forgetPosts } from "@/lib/insight-snapshots";
import { isPermission, isTokenDead, sameMedia } from "@/lib/page-publish";
import { toIso } from "@/lib/page-posts";
import { pageTokenFor, type ReachCandidate } from "@/lib/page-reach";

/** Posts per request: about 3 Graph calls each, under Workers' ~50 per request. */
export const MAX_DELETES = 10;

export type DeleteResult =
  | { ok: true; postId: string; scheduled: boolean; scheduledTime: string | null; message: string | null }
  | { ok: false; error: string };

interface Found { id: string; message?: string; permalink_url?: string; scheduled_publish_time?: number | string }
const fail = (error: string): DeleteResult => ({ ok: false, error });
const FIELDS = "id,message,permalink_url,scheduled_publish_time";

/** The post among the Page's scheduled ones, by its own id or by its photo / video id. */
async function findScheduled(pageId: string, id: string, token: string): Promise<Found | null> {
  const same = sameMedia(pageId, id);
  let after = "";
  for (let i = 0; i < 3; i++) {
    const r = await graphFetch<{ data?: Found[]; paging?: { next?: string; cursors?: { after?: string } } }>(
      `/${pageId}/scheduled_posts?fields=${FIELDS}&limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`, token);
    const hit = r.data?.find(same);
    if (hit) return hit;
    after = r.paging?.next ? r.paging.cursors?.after ?? "" : "";
    if (!after) break;
  }
  return null;
}

/** Delete one post, trying the tokens that manage the Page. */
export async function deletePagePost(pageId: string, id: string, candidates: ReachCandidate[], published = false): Promise<DeleteResult> {
  if (!/^\d+$/.test(pageId) || !new RegExp(`^(?:${pageId}_)?\\d+$`).test(id)) return fail("Mã Trang hoặc mã bài không hợp lệ");
  let last = fail("Không có token nào quản lý Trang này");
  for (const c of candidates) {
    try {
      const token = await pageTokenFor(c, pageId);
      let post = await findScheduled(pageId, id, token);
      const scheduled = !!post;
      if (!post) {
        if (!published) return fail("Bài không còn trong danh sách hẹn giờ (đã lên Trang hoặc đã xoá) — chưa xoá gì");
        if (!id.startsWith(`${pageId}_`)) return fail("Bài đã đăng cần id đầy đủ dạng idTrang_idBài — chưa xoá gì");
        post = await graphFetch<Found>(`/${id}?fields=id,message`, token);
      }
      const r = await graphDelete<{ success?: boolean }>(`/${post.id}`, token);
      if (r.success !== true) return fail("Facebook không xác nhận đã xoá — đọc lại danh sách bài để kiểm tra");
      return { ok: true, postId: post.id, scheduled, scheduledTime: scheduled ? toIso(post.scheduled_publish_time) : null, message: post.message?.slice(0, 200) ?? null };
    } catch (e) {
      const i = parseGraphError(e);
      last = fail(`${i.code ? `#${i.code} ` : ""}${i.message}`);
      if (isAbuseError(e) || !(isPermission(e) || isTokenDead(e))) return last;
    }
  }
  return last;
}

/** Delete several posts one after another; the saved "Nội dung" lists forget the deleted ones. */
export async function deletePagePosts(
  ownerId: number, posts: Array<{ pageId: string; postId: string }>, tokensOf: (pageId: string) => ReachCandidate[], published = false,
): Promise<Array<{ pageId: string; postId: string } & DeleteResult>> {
  const out: Array<{ pageId: string; postId: string } & DeleteResult> = [];
  const gone = new Map<string, string[]>();
  for (const p of posts) {
    const r = await deletePagePost(p.pageId, p.postId, tokensOf(p.pageId), published);
    if (r.ok) gone.set(p.pageId, [...(gone.get(p.pageId) ?? []), r.postId]);
    out.push({ ...p, ...r });
  }
  // The posts are gone either way: a list that cannot be updated is read again later.
  for (const [pageId, ids] of gone) await forgetPosts(ownerId, pageId, ids).catch((e) => console.error("[posts-delete]", e));
  return out;
}
