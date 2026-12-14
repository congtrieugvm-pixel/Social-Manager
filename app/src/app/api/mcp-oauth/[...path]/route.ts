import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { OAuthError, approve, checkAuthorize, denyUrl, registerClient, resourceMetadata, serverMetadata, token } from "@/lib/mcp-oauth";

// OAuth for MCP clients (see lib/mcp-oauth.ts). /.well-known/oauth-* are rewritten here (next.config).
//   GET  resource-metadata | server-metadata   discovery (public)
//   POST register                              dynamic client registration (public)
//   POST token                                 code / refresh → access token (public, PKCE)
//   POST approve                               the consent form on /mcp-authorize (signed in, same origin)
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version", "Cache-Control": "no-store" };
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: cors });
const oauthFail = (e: unknown) => e instanceof OAuthError
  ? json({ error: e.code, error_description: e.message }, e.status)
  : json({ error: "server_error", error_description: "Lỗi máy chủ" }, 500);

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: Request, ctx: Ctx) {
  const route = (await ctx.params).path.join("/");
  const origin = new URL(req.url).origin;
  if (route === "resource-metadata") return json(resourceMetadata(origin));
  if (route === "server-metadata") return json(serverMetadata(origin));
  return json({ error: "not_found" }, 404);
}

export async function POST(req: Request, ctx: Ctx) {
  const route = (await ctx.params).path.join("/");
  const url = new URL(req.url);
  try {
    const text = await req.text();
    if (route === "register") {
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(text || "{}"); } catch { throw new OAuthError("invalid_client_metadata", "JSON không hợp lệ"); }
      return json(await registerClient(body), 201);
    }
    if (route === "token") {
      const form = (req.headers.get("content-type") ?? "").includes("application/json")
        ? new URLSearchParams(Object.entries(JSON.parse(text || "{}") as Record<string, string>))
        : new URLSearchParams(text);
      return json(await token(form));
    }
    if (route === "approve") {
      // The consent form: only from this website's own page, by the signed-in user.
      if (req.headers.get("origin") !== url.origin) return new NextResponse("Nguồn yêu cầu không hợp lệ", { status: 403 });
      const user = await getCurrentUser();
      if (!user) return NextResponse.redirect(new URL("/login", url), 303);
      const form = new URLSearchParams(text);
      const r = await checkAuthorize(form);
      const to = form.get("decision") === "allow" ? await approve(user.id, r) : denyUrl(r);
      return NextResponse.redirect(to, 303);
    }
    return json({ error: "not_found" }, 404);
  } catch (e) { return oauthFail(e); }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: cors });
}
