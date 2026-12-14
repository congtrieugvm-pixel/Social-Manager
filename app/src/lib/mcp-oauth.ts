// OAuth 2.1 for MCP clients (claude.ai connector "Connect", Claude Code /mcp): dynamic client
// registration, authorization code + PKCE (S256), refresh. The user approves ONCE on the website;
// the access token is an MCP key (mcp_keys) with NO expiry — it works until revoked on the
// Utilities page. Refreshing (if a client ever does) issues a new access token and keeps the same
// refresh token, so a connection never has to be signed in again.

import { and, eq, isNull, lt } from "drizzle-orm";
import { db } from "@/lib/db";
import { mcpKeys, mcpOauthClients, mcpOauthCodes } from "@/lib/db/schema";
import { sha256Hex } from "@/lib/ext-auth";
import { createMcpKey, generateMcpKey } from "@/lib/mcp-auth";

const now = () => Math.floor(Date.now() / 1000);
const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = (prefix: string) => prefix + b64url(crypto.getRandomValues(new Uint8Array(32)));
const CODE_TTL = 600;

export class OAuthError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

// ── metadata (RFC 9728 / RFC 8414) ──────────────────────────────────────────────────────────
export const resourceMetadata = (origin: string) => ({
  resource: `${origin}/api/mcp`,
  authorization_servers: [origin],
  bearer_methods_supported: ["header"],
  scopes_supported: ["mcp"],
  resource_name: "Social Manager",
});
export const serverMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/mcp-authorize`,
  token_endpoint: `${origin}/api/mcp-oauth/token`,
  registration_endpoint: `${origin}/api/mcp-oauth/register`,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  scopes_supported: ["mcp"],
});

// ── clients (RFC 7591) ──────────────────────────────────────────────────────────────────────
/** https anywhere, or http only back to this computer (Claude Code's local callback). */
export function allowedRedirect(uri: string): boolean {
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash || uri.length > 500) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

export async function registerClient(body: Record<string, unknown>) {
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 10 || !uris.every(allowedRedirect)) throw new OAuthError("invalid_redirect_uri", "redirect_uris: cần link https (hoặc http://localhost)");
  const name = typeof body.client_name === "string" && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : "Claude";
  const clientId = random("smc_");
  const t = now();
  await db.insert(mcpOauthClients).values({ clientId, name, redirectUris: JSON.stringify(uris), createdAt: t });
  return {
    client_id: clientId, client_id_issued_at: t, client_name: name, redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
  };
}

export interface AuthorizeRequest { clientId: string; clientName: string; redirectUri: string; state: string; codeChallenge: string }

/** Check an authorization request. Errors here are shown on the page (never redirected: the
 *  redirect_uri itself may be the problem). */
export async function checkAuthorize(p: URLSearchParams | Record<string, string | undefined>): Promise<AuthorizeRequest> {
  const get = (k: string) => (p instanceof URLSearchParams ? p.get(k) : p[k]) ?? "";
  const clientId = get("client_id"), redirectUri = get("redirect_uri");
  const [client] = clientId ? await db.select().from(mcpOauthClients).where(eq(mcpOauthClients.clientId, clientId)) : [];
  if (!client) throw new OAuthError("invalid_client", "Ứng dụng chưa đăng ký (client_id không đúng). Hãy kết nối lại từ Claude.");
  const uris: string[] = JSON.parse(client.redirectUris);
  if (!uris.includes(redirectUri)) throw new OAuthError("invalid_request", "Địa chỉ quay lại (redirect_uri) không khớp ứng dụng đã đăng ký.");
  if (get("response_type") !== "code") throw new OAuthError("unsupported_response_type", "Chỉ hỗ trợ response_type=code.");
  const codeChallenge = get("code_challenge");
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge) || (get("code_challenge_method") || "S256") !== "S256") throw new OAuthError("invalid_request", "Thiếu PKCE (code_challenge, S256).");
  return { clientId, clientName: client.name ?? "Claude", redirectUri, state: get("state").slice(0, 500), codeChallenge };
}

/** The user approved: a one-use code (10 minutes) → the URL to send the browser back to. */
export async function approve(owner: number, r: AuthorizeRequest): Promise<string> {
  const code = random("smo_");
  await db.delete(mcpOauthCodes).where(lt(mcpOauthCodes.expiresAt, now()));
  await db.insert(mcpOauthCodes).values({ codeHash: await sha256Hex(code), clientId: r.clientId, ownerUserId: owner, redirectUri: r.redirectUri, codeChallenge: r.codeChallenge, expiresAt: now() + CODE_TTL });
  const back = new URL(r.redirectUri);
  back.searchParams.set("code", code);
  if (r.state) back.searchParams.set("state", r.state);
  return back.toString();
}

export function denyUrl(r: AuthorizeRequest): string {
  const back = new URL(r.redirectUri);
  back.searchParams.set("error", "access_denied");
  if (r.state) back.searchParams.set("state", r.state);
  return back.toString();
}

const s256 = async (verifier: string) => b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));

/** POST /token: authorization_code or refresh_token. No expires_in: the token does not expire. */
export async function token(form: URLSearchParams) {
  const grant = form.get("grant_type");
  if (grant === "authorization_code") {
    const code = form.get("code") ?? "";
    const [row] = code ? await db.select().from(mcpOauthCodes).where(eq(mcpOauthCodes.codeHash, await sha256Hex(code))) : [];
    if (!row) throw new OAuthError("invalid_grant", "Mã cấp quyền không đúng hoặc đã dùng");
    await db.delete(mcpOauthCodes).where(eq(mcpOauthCodes.codeHash, row.codeHash)); // one use
    if (row.expiresAt < now()) throw new OAuthError("invalid_grant", "Mã cấp quyền đã hết hạn");
    if (form.get("client_id") && form.get("client_id") !== row.clientId) throw new OAuthError("invalid_grant", "client_id không khớp");
    if ((form.get("redirect_uri") ?? row.redirectUri) !== row.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri không khớp");
    const verifier = form.get("code_verifier") ?? "";
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || (await s256(verifier)) !== row.codeChallenge) throw new OAuthError("invalid_grant", "PKCE không khớp");
    const [client] = await db.select({ name: mcpOauthClients.name }).from(mcpOauthClients).where(eq(mcpOauthClients.clientId, row.clientId));
    const refresh = random("smr_");
    const { key } = await createMcpKey(row.ownerUserId, `${client?.name ?? "Claude"} (kết nối OAuth)`, { clientId: row.clientId, refreshHash: await sha256Hex(refresh) });
    return { access_token: key, token_type: "Bearer", refresh_token: refresh, scope: "mcp" };
  }
  if (grant === "refresh_token") {
    const refresh = form.get("refresh_token") ?? "";
    const [row] = refresh ? await db.select({ id: mcpKeys.id, clientId: mcpKeys.clientId }).from(mcpKeys)
      .where(and(eq(mcpKeys.refreshHash, await sha256Hex(refresh)), isNull(mcpKeys.revokedAt))) : [];
    if (!row) throw new OAuthError("invalid_grant", "Kết nối đã bị thu hồi — kết nối lại từ Claude");
    if (form.get("client_id") && row.clientId && form.get("client_id") !== row.clientId) throw new OAuthError("invalid_grant", "client_id không khớp");
    const key = generateMcpKey();
    await db.update(mcpKeys).set({ keyHash: await sha256Hex(key) }).where(eq(mcpKeys.id, row.id));
    return { access_token: key, token_type: "Bearer", refresh_token: refresh, scope: "mcp" };
  }
  throw new OAuthError("unsupported_grant_type", "grant_type phải là authorization_code hoặc refresh_token");
}
