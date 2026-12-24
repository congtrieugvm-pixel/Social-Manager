import { NextResponse } from "next/server";
import { getOwnerId } from "@/lib/scope";
import { readBody } from "@/lib/req-body";
import { loadCandidates } from "@/lib/insight-tokens";
import { callsPerPage, checkPost, publishToPage, type PublishResult } from "@/lib/page-publish";
import { errorResponse } from "../_util";

// POST /api/insight/publish  { pages: [{ pageId, tokens: [tokenId…] }], post: { message, link?, imageUrls?, videoUrl?, scheduledAt?, aiLabel? } }
// → { results: { [pageId]: { ok, postId, via, scheduled, aiLabel? } | { ok: false, error } }, maxPages }
// Publishes (or schedules) the post on each Page with a token that manages it. The body is the real
// request body (a long post can exceed header limits); the X-Body header is still accepted.
// Workers allow ~50 outgoing calls per request: a request takes only as many Pages as fit
// (`maxPages` tells the client how to split).
export async function POST(req: Request) {
  try {
    const ownerId = await getOwnerId();
    let body: { pages?: Array<{ pageId?: unknown; tokens?: unknown }>; post?: Record<string, unknown> } = {};
    if (req.headers.get("x-body") !== null) body = await readBody(req);
    else { try { body = JSON.parse(await req.text()); } catch { body = {}; } }
    let post;
    try { post = checkPost(body.post ?? {}); }
    catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Bài đăng không hợp lệ" }, { status: 400 }); }
    const maxPages = Math.max(1, Math.min(10, Math.floor(40 / callsPerPage(post))));
    const pages = (Array.isArray(body.pages) ? body.pages : [])
      .filter((p): p is { pageId: string; tokens: number[] } => typeof p?.pageId === "string" && /^\d+$/.test(p.pageId) && Array.isArray(p.tokens))
      .slice(0, maxPages);
    if (pages.length === 0) return NextResponse.json({ error: "Chưa chọn Trang nào" }, { status: 400 });

    const candidates = await loadCandidates(ownerId, [...new Set(pages.flatMap((p) => p.tokens.map(Number)))]);
    const byId = new Map(candidates.map((c) => [c.tokenId, c]));
    const results: Record<string, PublishResult> = {};
    // One Page after another: gentler on Facebook's rate limits than all at once.
    for (const p of pages) {
      const mine = p.tokens.map((t) => byId.get(Number(t))).filter((c): c is NonNullable<typeof c> => !!c);
      results[p.pageId] = mine.length ? await publishToPage(p.pageId, mine, post) : { ok: false, error: "Không có token nào của bạn quản lý Trang này" };
    }
    return NextResponse.json({ results, maxPages }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
