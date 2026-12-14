import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { appUsers } from "@/lib/db/schema";
import { getOwnerId } from "@/lib/scope";
import { AuthError } from "@/lib/auth";
import { sha256Hex } from "@/lib/ext-auth";
import { generateMcpKey } from "@/lib/mcp-auth";

// The current user's MCP key (session-authenticated, from the Utilities page).
//   GET → { exists }   POST → { key } (generate/rotate; plaintext returned ONCE)   DELETE → { ok }
const noStore = { "Cache-Control": "no-store" };
const fail = (e: unknown) => e instanceof AuthError
  ? NextResponse.json({ error: e.message }, { status: e.status, headers: noStore })
  : NextResponse.json({ error: "Lỗi server" }, { status: 500, headers: noStore });

export async function GET() {
  try {
    const ownerId = await getOwnerId();
    const [u] = await db.select({ h: appUsers.mcpKeyHash }).from(appUsers).where(eq(appUsers.id, ownerId));
    return NextResponse.json({ exists: !!u?.h }, { headers: noStore });
  } catch (e) { return fail(e); }
}

export async function POST() {
  try {
    const ownerId = await getOwnerId();
    const key = generateMcpKey();
    await db.update(appUsers).set({ mcpKeyHash: await sha256Hex(key) }).where(eq(appUsers.id, ownerId));
    return NextResponse.json({ key }, { headers: noStore });
  } catch (e) { return fail(e); }
}

export async function DELETE() {
  try {
    const ownerId = await getOwnerId();
    await db.update(appUsers).set({ mcpKeyHash: null }).where(eq(appUsers.id, ownerId));
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch (e) { return fail(e); }
}
