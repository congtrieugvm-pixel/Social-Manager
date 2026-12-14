// MCP keys: let Claude (an MCP client) act for one website user on /api/mcp. A key NEVER expires —
// it stops working only when the user revokes it (Utilities page) or the user is locked. A user can
// hold several keys (Claude Code, claude.ai, another computer…): making a new one never cuts the
// others. Only sha256 hashes are stored (mcp_keys). OAuth connections (claude.ai "Connect") are
// rows here too — see mcp-oauth.ts.

import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { appUsers, mcpKeys } from "@/lib/db/schema";
import { AuthError } from "@/lib/auth";
import { sha256Hex } from "@/lib/ext-auth";

const b64url = (bytes: Uint8Array) =>
  Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const now = () => Math.floor(Date.now() / 1000);

/** A fresh key: "smm_" + 32 random bytes. */
export function generateMcpKey(): string {
  return "smm_" + b64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** The key sent with an MCP request: "Authorization: Bearer <key>" (Claude Code, OAuth clients), or
 *  "?key=<key>" in the URL (a claude.ai connector added with the key in its address). */
export function mcpKeyOf(req: Request): string {
  const header = req.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(header)?.[1];
  return (bearer ?? new URL(req.url).searchParams.get("key") ?? "").trim();
}

/** The owner id for a request bearing a valid MCP key, or throws 401. */
export async function requireMcpKey(req: Request): Promise<number> {
  const key = mcpKeyOf(req);
  if (!key || key.length > 200 || !key.startsWith("smm_")) throw new AuthError("Thiếu hoặc sai MCP key.", 401);
  const [row] = await db
    .select({ id: mcpKeys.id, owner: mcpKeys.ownerUserId, lastUsedAt: mcpKeys.lastUsedAt, isActive: appUsers.isActive })
    .from(mcpKeys)
    .innerJoin(appUsers, eq(appUsers.id, mcpKeys.ownerUserId))
    .where(and(eq(mcpKeys.keyHash, await sha256Hex(key)), isNull(mcpKeys.revokedAt)));
  if (!row || !row.isActive) throw new AuthError("MCP key không hợp lệ, đã bị thu hồi, hoặc tài khoản bị khoá.", 401);
  // "Last used" for the Utilities list — at most one write an hour per key.
  if (!row.lastUsedAt || row.lastUsedAt < now() - 3600) await db.update(mcpKeys).set({ lastUsedAt: now() }).where(eq(mcpKeys.id, row.id));
  return row.owner;
}

/** Make a new key for this user (the others keep working). Plaintext is returned once. */
export async function createMcpKey(owner: number, label: string, extra: { clientId?: string; refreshHash?: string } = {}) {
  const key = generateMcpKey();
  const [row] = await db.insert(mcpKeys).values({
    ownerUserId: owner, keyHash: await sha256Hex(key), label: label.trim().slice(0, 80) || "MCP key",
    clientId: extra.clientId ?? null, refreshHash: extra.refreshHash ?? null, createdAt: now(),
  }).returning({ id: mcpKeys.id });
  return { id: row.id, key };
}

/** This user's keys still working (newest first) — never the key itself. */
export async function listMcpKeys(owner: number) {
  const rows = await db.select({ id: mcpKeys.id, label: mcpKeys.label, clientId: mcpKeys.clientId, createdAt: mcpKeys.createdAt, lastUsedAt: mcpKeys.lastUsedAt })
    .from(mcpKeys).where(and(eq(mcpKeys.ownerUserId, owner), isNull(mcpKeys.revokedAt))).orderBy(desc(mcpKeys.createdAt), desc(mcpKeys.id));
  return rows.map((r) => ({ id: r.id, label: r.label, kind: r.clientId ? "oauth" : "key", createdAt: r.createdAt, lastUsedAt: r.lastUsedAt }));
}

export async function revokeMcpKey(owner: number, id: number) {
  const done = await db.update(mcpKeys).set({ revokedAt: now() })
    .where(and(eq(mcpKeys.id, id), eq(mcpKeys.ownerUserId, owner), isNull(mcpKeys.revokedAt))).returning({ id: mcpKeys.id });
  if (!done.length) throw new AuthError("Không tìm thấy key", 404);
  return { ok: true };
}
