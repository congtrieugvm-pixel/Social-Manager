import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Bot, ShieldCheck } from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import { OAuthError, checkAuthorize } from "@/lib/mcp-oauth";

// OAuth consent for MCP clients: claude.ai's connector "Connect" (or Claude Code /mcp) opens this
// page. The signed-in user approves once; the connection then works with no expiry until it is
// revoked under Tiện ích › Kết nối Claude.
export const metadata: Metadata = { title: "Kết nối Claude · Social Manager", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | string[] | undefined>>;

export default async function Page({ searchParams }: { searchParams: SP }) {
  const raw = await searchParams;
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === "string") params[k] = v;
  const user = await getCurrentUser();
  if (!user) redirect(`/login?from=${encodeURIComponent(`/mcp-authorize?${new URLSearchParams(params)}`)}`);

  let req;
  try { req = await checkAuthorize(params); }
  catch (e) {
    return (
      <div className="card" style={{ maxWidth: 520, margin: "40px auto", display: "grid", gap: 8 }}>
        <h1 className="h2-serif" style={{ fontSize: 20, margin: 0 }}>Không kết nối được</h1>
        <p style={{ color: "var(--muted)", margin: 0 }}>{e instanceof OAuthError ? e.message : "Yêu cầu không hợp lệ."}</p>
      </div>
    );
  }

  const hidden = { client_id: req.clientId, redirect_uri: req.redirectUri, state: req.state, code_challenge: req.codeChallenge, code_challenge_method: "S256", response_type: "code" };
  return (
    <div className="card" style={{ maxWidth: 540, margin: "40px auto", display: "grid", gap: 14 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <Bot size={26} aria-hidden="true" style={{ color: "var(--accent)" }} />
        <h1 className="h2-serif" style={{ fontSize: 22, margin: 0 }}>Cho phép <b>{req.clientName}</b> điều khiển Social Manager?</h1>
      </div>
      <p style={{ margin: 0, lineHeight: 1.6 }}>
        Claude sẽ làm được mọi việc bạn làm trên website bằng tài khoản <b>{user.username}</b>: xem và sửa tài khoản TikTok/Facebook,
        mở trình duyệt trên máy Windows, đăng bài lên Trang… Claude được dặn hỏi lại bạn trước khi xoá, sửa hàng loạt hay đăng công khai.
      </p>
      <p style={{ margin: 0, display: "flex", gap: 8, alignItems: "flex-start", color: "var(--muted)", fontSize: 13.5, lineHeight: 1.6 }}>
        <ShieldCheck size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: 3 }} />
        Chỉ cần cho phép một lần: kết nối không hết hạn, không phải đăng nhập lại. Muốn cắt kết nối thì vào Tiện ích › Kết nối Claude › Thu hồi.
      </p>
      <form method="post" action="/api/mcp-oauth/approve" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <button className="btn btn-primary" type="submit" name="decision" value="allow">Cho phép</button>
        <button className="btn" type="submit" name="decision" value="deny">Từ chối</button>
      </form>
      <small style={{ color: "var(--dim)" }}>Sau khi bấm, trình duyệt quay về {new URL(req.redirectUri).host}.</small>
    </div>
  );
}
