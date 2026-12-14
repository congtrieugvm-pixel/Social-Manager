// MCP key: lets Claude (an MCP client) act for one website user on /api/mcp. Shown once on
// generation; only its sha256 is stored (app_users.mcp_key_hash). Separate from the extension key.

import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { appUsers } from "@/lib/db/schema";
import { AuthError } from "@/lib/auth";
import { sha256Hex } from "@/lib/ext-auth";

const b64url = (bytes: Uint8Array) =>
  Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A fresh key: "smm_" + 32 random bytes. */
export function generateMcpKey(): string {
  return "smm_" + b64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** The key sent with an MCP request: "Authorization: Bearer <key>" (Claude Code), or "?key=<key>"
 *  in the URL (claude.ai custom connectors, which can't set headers). */
export function mcpKeyOf(req: Request): string {
  const header = req.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(header)?.[1];
  return (bearer ?? new URL(req.url).searchParams.get("key") ?? "").trim();
}

/** The owner id for a request bearing a valid MCP key, or throws 401. */
export async function requireMcpKey(req: Request): Promise<number> {
  const key = mcpKeyOf(req);
  if (!key || key.length > 200 || !key.startsWith("smm_")) throw new AuthError("Thiếu hoặc sai MCP key.", 401);
  const [user] = await db
    .select({ id: appUsers.id, isActive: appUsers.isActive })
    .from(appUsers)
    .where(eq(appUsers.mcpKeyHash, await sha256Hex(key)));
  if (!user || !user.isActive) throw new AuthError("MCP key không hợp lệ hoặc tài khoản bị khoá.", 401);
  return user.id;
}
