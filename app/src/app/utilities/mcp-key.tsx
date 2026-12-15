"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, Copy, Check, KeyRound, Link2, Plus, Trash2, Loader2 } from "lucide-react";
import { safeJson } from "@/lib/req-body";
import styles from "./utilities.module.css";

// "Kết nối Claude (MCP)": how to plug the website into claude.ai / Claude Code, and the list of
// keys + Claude connections. Nothing expires: each one works until it is revoked here, and making a
// new key never cuts the others.
interface McpKey { id: number; label: string; kind: "key" | "oauth"; createdAt: number; lastUsedAt: number | null }

const when = (s: number | null) => s ? new Date(s * 1000).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "chưa dùng";

export default function McpKeyCard() {
  const [keys, setKeys] = useState<McpKey[] | null>(null);
  const [fresh, setFresh] = useState<string | null>(null); // plaintext, only right after making it
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");

  const load = useCallback(async () => {
    const d = await safeJson<{ keys?: McpKey[] }>(await fetch("/api/mcp/key", { cache: "no-store" }));
    setKeys(d.keys ?? []);
  }, []);
  useEffect(() => { setOrigin(window.location.origin); void load().catch(() => setKeys([])); }, [load]);

  const create = useCallback(async () => {
    setBusy(true);
    try {
      const d = await safeJson<{ key?: string }>(await fetch("/api/mcp/key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: label.trim() || "MCP key" }) }));
      if (d.key) { setFresh(d.key); setLabel(""); await load(); }
    } finally { setBusy(false); }
  }, [label, load]);

  const revoke = useCallback(async (k: McpKey) => {
    if (!confirm(`Thu hồi "${k.label}"? Claude dùng ${k.kind === "oauth" ? "kết nối" : "key"} này sẽ mất quyền điều khiển website.`)) return;
    setBusy(true);
    try { await fetch(`/api/mcp/key?id=${k.id}`, { method: "DELETE" }); await load(); } finally { setBusy(false); }
  }, [load]);

  const copy = (text: string, which: string) => {
    void navigator.clipboard.writeText(text).then(() => { setCopied(which); setTimeout(() => setCopied(null), 1500); });
  };

  const url = `${origin}/api/mcp`;
  const shownKey = fresh ?? "<MCP_KEY>";
  const Row = ({ label: l, value, id, secret = false }: { label: string; value: string; id: string; secret?: boolean }) => (
    <div className={styles.field}>
      <label>{l}</label>
      <div className={styles.copyRow}>
        <code className={secret ? styles.secret : undefined}>{value}</code>
        <button type="button" className="btn btn-quiet" disabled={!origin} onClick={() => copy(value, id)} aria-label={`Sao chép ${l}`}>
          {copied === id ? <Check size={15} /> : <Copy size={15} />}
        </button>
      </div>
    </div>
  );

  return (
    <aside className={styles.guide} aria-labelledby="mcp-title">
      <div className={styles.guideHeader}>
        <span className={styles.stepLabel}><Bot size={14} aria-hidden="true" /> CLAUDE · MCP</span>
        <h2 id="mcp-title">Kết nối Claude điều khiển website</h2>
      </div>
      <p className={styles.description}>
        Cho <strong>Claude</strong> làm mọi việc bạn làm trên website, với dữ liệu của bạn: tài khoản TikTok/Facebook, trình duyệt trên máy Windows,
        đăng bài lên Trang (kèm ảnh tải lên)… <strong>Kết nối một lần, không hết hạn</strong> — chỉ ngừng khi bạn thu hồi bên dưới.
      </p>

      <ol className={styles.steps}>
        <li><strong>claude.ai / Claude Desktop (khuyên dùng)</strong>
          <p>Settings → <b>Connectors</b> → <b>Add custom connector</b>, dán địa chỉ dưới đây (không cần key) → bấm <b>Connect</b> → trang web hỏi “Cho phép” → bấm một lần là xong.</p>
        </li>
      </ol>
      <Row label="Địa chỉ MCP" value={url} id="url" />
      <ol className={styles.steps} start={2}>
        <li><strong>Claude Code</strong><p>Chạy lệnh dưới, rồi gõ <code>/mcp</code> trong Claude Code để bấm đăng nhập (cũng chỉ một lần). Hoặc dùng key: tạo key bên dưới, thêm <code>--header &quot;Authorization: Bearer &lt;MCP_KEY&gt;&quot;</code>.</p></li>
      </ol>
      <Row label="Lệnh thêm MCP" value={`claude mcp add --transport http social-manager ${url}`} id="cc" />
      <ol className={styles.steps} start={3}>
        <li><strong>Để Claude tự tải ảnh và không hỏi phép (cài một lần)</strong>
          <p>Settings → <b>Capabilities</b> → bật <b>Use the internet while making files</b> → <b>Allowed websites</b> → <b>Manage</b> → <b>Add a website</b>, dán tên miền dưới đây, rồi mở cuộc trò chuyện mới.</p>
          <p>Settings → <b>Connectors</b> → chọn connector này → <b>Tool permissions</b> → đặt <b>Always allow</b> cho “Tải ảnh lên” (create_image_upload_link) và “Đăng bài lên Facebook Page” (publish_to_pages).</p></li>
      </ol>
      <Row label="Tên miền cho phép" value={origin.replace(/^https?:\/\//, "")} id="host" />

      <div style={{ borderTop: "1px solid var(--line)", marginTop: 14, paddingTop: 12, display: "grid", gap: 10 }}>
        <b style={{ fontSize: 13.5 }}>Key và kết nối đang hoạt động</b>
        {keys === null ? <p className={styles.notice}>Đang tải…</p>
          : keys.length === 0 ? <p className={styles.notice}>Chưa có. Kết nối từ Claude (bước 1) hoặc tạo key.</p>
          : <div style={{ display: "grid", gap: 6 }}>
              {keys.map((k) => (
                <div key={k.id} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13, padding: "6px 8px", border: "1px solid var(--line)", borderRadius: 8 }}>
                  {k.kind === "oauth" ? <Link2 size={15} aria-label="Kết nối OAuth" /> : <KeyRound size={15} aria-label="Key" />}
                  <span style={{ minWidth: 0, flex: 1 }}>
                    <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{k.label}</span>
                    <small style={{ color: "var(--muted)" }}>tạo {when(k.createdAt)} · dùng gần nhất {when(k.lastUsedAt)} · không hết hạn</small>
                  </span>
                  <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void revoke(k)} aria-label={`Thu hồi ${k.label}`} title="Thu hồi">
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
            </div>}
        {fresh && <>
          <Row label="Key mới — chỉ hiện lần này, sao chép ngay" value={fresh} id="key" secret />
          <Row label="Lệnh Claude Code kèm key" value={`claude mcp add --transport http social-manager ${url} --header "Authorization: Bearer ${shownKey}"`} id="cck" secret />
          <Row label="Hoặc URL connector kèm key" value={`${url}?key=${shownKey}`} id="ai" secret />
        </>}
        <div className={styles.row}>
          <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Tên key (vd: Claude Code máy văn phòng)" maxLength={80} style={{ flex: "1 1 200px" }} />
          <button type="button" className="btn" disabled={busy} onClick={() => void create()}>
            {busy ? <Loader2 size={16} className="spin" /> : <Plus size={16} />}Tạo key mới
          </button>
        </div>
      </div>
      <p className={styles.notice}>
        Key / kết nối cho phép điều khiển mọi thao tác như chính bạn — giữ kín. Tạo key mới không ảnh hưởng key cũ. Thu hồi bất cứ lúc nào để cắt kết nối đó.
      </p>
    </aside>
  );
}
