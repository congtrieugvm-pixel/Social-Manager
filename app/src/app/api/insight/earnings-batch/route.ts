import { NextResponse } from "next/server";
import { getOwnerId } from "@/lib/scope";
import { readBody } from "@/lib/req-body";
import { loadCandidates } from "@/lib/insight-tokens";
import { fetchEarningsDays } from "@/lib/page-earnings";
import { saveSnapshots } from "@/lib/insight-snapshots";
import { errorResponse } from "../_util";

const MAX_PAGES = 50; // Graph batch limit

// POST /api/insight/earnings-batch  { pages: [{ pageId, tokens: [tokenId…] }] }
// → { results: { [pageId]: EarningsDays | { error, cooling? } } }
// Content monetization earnings per day for the last 90 days, one Graph Batch call for the list.
// Answers are saved as snapshots (kind "earnings") so the tab opens without calling Graph.
export async function POST(req: Request) {
  try {
    const ownerId = await getOwnerId();
    const body = await readBody<{ pages?: Array<{ pageId?: unknown; tokens?: unknown }> }>(req);
    const pages = (Array.isArray(body.pages) ? body.pages : [])
      .filter((p): p is { pageId: string; tokens: number[] } => typeof p?.pageId === "string" && /^\d+$/.test(p.pageId) && Array.isArray(p.tokens))
      .slice(0, MAX_PAGES);
    if (!pages.length) return NextResponse.json({ error: "Chưa có Trang nào" }, { status: 400 });

    const byId = new Map((await loadCandidates(ownerId, [...new Set(pages.flatMap((p) => p.tokens.map(Number)))])).map((c) => [c.tokenId, c]));
    const results = await fetchEarningsDays(
      pages.map((p) => ({ pageId: p.pageId, candidates: p.tokens.map((t) => byId.get(Number(t))).filter((c): c is NonNullable<typeof c> => !!c) })),
    );
    await saveSnapshots(ownerId, "earnings", Object.entries(results).filter(([, r]) => !("error" in r)).map(([key, data]) => ({ key, data })));
    return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
