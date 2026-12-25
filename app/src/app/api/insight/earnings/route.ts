import { NextResponse } from "next/server";
import { getOwnerId } from "@/lib/scope";
import { loadCandidates } from "@/lib/insight-tokens";
import { EarningsInputError, earningsRange, fetchPageEarnings } from "@/lib/page-earnings";
import { errorResponse } from "../_util";

// GET /api/insight/earnings?pageId=…&tokens=1,2[&days=28 | &from=YYYY-MM-DD&to=YYYY-MM-DD]
//   tokens = Insight token ids that can read the page (candidates).
// → { ok: true, total, currency, daily, bySource, approximate, notes, … } | { ok: false, error }
// Content monetization earnings of one Page, per Pacific day. Reads only; nothing is saved.
export async function GET(req: Request) {
  try {
    const ownerId = await getOwnerId();
    const q = new URL(req.url).searchParams;
    const pageId = (q.get("pageId") ?? "").trim();
    if (!/^\d+$/.test(pageId)) return NextResponse.json({ error: "pageId không hợp lệ" }, { status: 400 });
    const range = earningsRange({ days: q.get("days"), from: q.get("from"), to: q.get("to") });
    const candidates = await loadCandidates(ownerId, (q.get("tokens") ?? "").split(",").map(Number));
    if (!candidates.length) return NextResponse.json({ error: "Không có token nào đọc được Trang này" }, { status: 400 });
    const result = await fetchPageEarnings(pageId, candidates, range);
    return NextResponse.json(result, { status: result.ok ? 200 : 502, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof EarningsInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    return errorResponse(e);
  }
}
