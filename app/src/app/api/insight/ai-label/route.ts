import { NextResponse } from "next/server";
import { getOwnerId } from "@/lib/scope";
import { readBody } from "@/lib/req-body";
import { loadCandidates } from "@/lib/insight-tokens";
import { MAX_LABELS, setAiLabel, type AiLabelResult } from "@/lib/page-publish";
import { errorResponse } from "../_util";

// POST /api/insight/ai-label  { posts: [{ pageId, postId, tokens: [tokenId…] }], on?: boolean }
// → { results: { [pageId_postId]: { ok, postId } | { ok: false, pending, error } } }
// Adds (default) or removes Facebook's "AI info" label on posts already published or scheduled.
// postId = what publishing returned, or the full "{page}_{post}" id.
export async function POST(req: Request) {
  try {
    const ownerId = await getOwnerId();
    const body = await readBody<{ posts?: Array<{ pageId?: unknown; postId?: unknown; tokens?: unknown }>; on?: unknown }>(req);
    if (body.on != null && typeof body.on !== "boolean") return NextResponse.json({ error: "on: phải là true hoặc false" }, { status: 400 });
    const posts = (Array.isArray(body.posts) ? body.posts : [])
      .filter((p): p is { pageId: string; postId: string; tokens: number[] } => typeof p?.pageId === "string" && typeof p.postId === "string" && Array.isArray(p.tokens));
    if (!posts.length) return NextResponse.json({ error: "Chưa có bài nào" }, { status: 400 });
    if (posts.length > MAX_LABELS) return NextResponse.json({ error: `Tối đa ${MAX_LABELS} bài mỗi lần` }, { status: 400 });

    const byId = new Map((await loadCandidates(ownerId, [...new Set(posts.flatMap((p) => p.tokens.map(Number)))])).map((c) => [c.tokenId, c]));
    const results: Record<string, AiLabelResult> = {};
    for (const p of posts) {
      const mine = p.tokens.map((t) => byId.get(Number(t))).filter((c): c is NonNullable<typeof c> => !!c);
      results[p.postId.startsWith(`${p.pageId}_`) ? p.postId : `${p.pageId}_${p.postId}`] = await setAiLabel(p.pageId, p.postId, body.on !== false, mine);
    }
    return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
