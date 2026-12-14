import { NextResponse } from "next/server";
import { getOwnerId } from "@/lib/scope";
import { AuthError } from "@/lib/auth";
import { readBody } from "@/lib/req-body";
import { createMcpKey, listMcpKeys, revokeMcpKey } from "@/lib/mcp-auth";

// The current user's MCP keys / Claude connections (session-authenticated, from the Utilities page).
// Keys never expire; a new key does not affect the others.
//   GET → { keys: [{ id, label, kind: "key"|"oauth", createdAt, lastUsedAt }] }
//   POST { label? } → { id, key }  (plaintext returned ONCE)
//   DELETE ?id= → { ok }            revoke one key / connection
const noStore = { "Cache-Control": "no-store" };
const fail = (e: unknown) => e instanceof AuthError
  ? NextResponse.json({ error: e.message }, { status: e.status, headers: noStore })
  : NextResponse.json({ error: "Lỗi server" }, { status: 500, headers: noStore });

export async function GET() {
  try {
    return NextResponse.json({ keys: await listMcpKeys(await getOwnerId()) }, { headers: noStore });
  } catch (e) { return fail(e); }
}

export async function POST(req: Request) {
  try {
    const owner = await getOwnerId();
    const body = await readBody<{ label?: unknown }>(req);
    const label = typeof body.label === "string" && body.label.trim() ? body.label : "MCP key";
    return NextResponse.json(await createMcpKey(owner, label), { headers: noStore });
  } catch (e) { return fail(e); }
}

export async function DELETE(req: Request) {
  try {
    const owner = await getOwnerId();
    const id = Number(new URL(req.url).searchParams.get("id"));
    if (!Number.isSafeInteger(id) || id <= 0) throw new AuthError("Thiếu id key", 400);
    return NextResponse.json(await revokeMcpKey(owner, id), { headers: noStore });
  } catch (e) { return fail(e); }
}
