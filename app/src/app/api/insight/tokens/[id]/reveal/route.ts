import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { insightTokens } from "@/lib/db/schema";
import { decrypt } from "@/lib/crypto";
import { getOwnerId } from "@/lib/scope";
import { errorResponse, parseId } from "../../../_util";

// GET — the full token, for the "Copy token" button. Only the token's owner, only on request
// (the token list itself still carries just the preview), never cached.
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const ownerId = await getOwnerId();
    const id = parseId((await ctx.params).id);
    if (!id) return NextResponse.json({ error: "id không hợp lệ" }, { status: 400 });
    const [row] = await db
      .select({ encToken: insightTokens.encToken })
      .from(insightTokens)
      .where(and(eq(insightTokens.id, id), eq(insightTokens.ownerUserId, ownerId)));
    if (!row) return NextResponse.json({ error: "Không tìm thấy token" }, { status: 404 });
    const token = await decrypt(row.encToken);
    if (!token) return NextResponse.json({ error: "Không giải mã được token" }, { status: 500 });
    return NextResponse.json({ token }, { headers: { "Cache-Control": "no-store, private" } });
  } catch (e) {
    return errorResponse(e);
  }
}
