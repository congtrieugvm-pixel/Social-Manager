import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth";
import { requireMcpKey } from "@/lib/mcp-auth";
import { handleRpc } from "@/lib/mcp-server";

// MCP endpoint (Streamable HTTP transport, stateless): Claude POSTs JSON-RPC messages, a batch or
// one, and gets JSON back. Auth: "Authorization: Bearer smm_…" (a key from the Utilities page, or the token
// from OAuth "Connect" — lib/mcp-oauth.ts) or "?key=smm_…". Keys never expire; 401 points to OAuth discovery.
// No server-sent events: every reply is a plain JSON response; GET is therefore 405.
const headers = { "Cache-Control": "no-store", "Content-Type": "application/json" };

export async function POST(req: Request) {
  let owner: number;
  try { owner = await requireMcpKey(req); }
  catch (e) {
    const message = e instanceof AuthError ? e.message : "Unauthorized";
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, {
      status: 401, headers: { ...headers, "WWW-Authenticate": `Bearer realm="social-manager-mcp", resource_metadata="${new URL(req.url).origin}/.well-known/oauth-protected-resource"` },
    });
  }
  const origin = new URL(req.url).origin;
  let body: unknown;
  try { body = JSON.parse(await req.text()); }
  catch { return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers }); }
  if (Array.isArray(body)) {
    if (!body.length || body.length > 20) return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batch phải có 1–20 lệnh" } }, { status: 400, headers });
    const replies = (await Promise.all(body.map((m) => handleRpc(owner, m, origin)))).filter(Boolean);
    return replies.length ? NextResponse.json(replies, { headers }) : new NextResponse(null, { status: 202 });
  }
  const reply = await handleRpc(owner, body as Parameters<typeof handleRpc>[1], origin);
  return reply ? NextResponse.json(reply, { headers }) : new NextResponse(null, { status: 202 });
}

export async function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}

export async function DELETE() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
