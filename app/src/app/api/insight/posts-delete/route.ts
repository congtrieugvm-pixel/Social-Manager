import { NextResponse } from "next/server";
import { getOwnerId } from "@/lib/scope";
import { readBody } from "@/lib/req-body";
import { loadCandidates } from "@/lib/insight-tokens";
import { MAX_DELETES, deletePagePosts } from "@/lib/page-post-delete";
import { errorResponse } from "../_util";

// POST /api/insight/posts-delete  { posts: [{ pageId, postId, tokens: [tokenId…] }], published?: boolean }
// → { results: [{ pageId, postId, ok, scheduled, scheduledTime, message } | { pageId, postId, ok: false, error }] }
// Deletes Page posts for good. Only posts still scheduled, unless published: true.
export async function POST(req: Request) {
  try {
    const ownerId = await getOwnerId();
    const body = await readBody<{ posts?: Array<{ pageId?: unknown; postId?: unknown; tokens?: unknown }>; published?: unknown }>(req);
    if (body.published != null && typeof body.published !== "boolean") return NextResponse.json({ error: "published: phải là true hoặc false" }, { status: 400 });
    const raw = Array.isArray(body.posts) ? body.posts : [];
    const posts = raw.filter((p): p is { pageId: string; postId: string; tokens: number[] } => typeof p?.pageId === "string" && typeof p.postId === "string" && Array.isArray(p.tokens));
    if (!posts.length || posts.length !== raw.length) return NextResponse.json({ error: "posts: cần danh sách {pageId, postId, tokens}" }, { status: 400 });
    if (posts.length > MAX_DELETES) return NextResponse.json({ error: `Tối đa ${MAX_DELETES} bài mỗi lần` }, { status: 400 });

    const byId = new Map((await loadCandidates(ownerId, [...new Set(posts.flatMap((p) => p.tokens.map(Number)))])).map((c) => [c.tokenId, c]));
    const tokensOf = (pageId: string) => [...new Set(posts.filter((p) => p.pageId === pageId).flatMap((p) => p.tokens.map(Number)))]
      .map((t) => byId.get(t)).filter((c): c is NonNullable<typeof c> => !!c);
    const results = await deletePagePosts(ownerId, posts.map(({ pageId, postId }) => ({ pageId, postId })), tokensOf, body.published === true);
    return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
