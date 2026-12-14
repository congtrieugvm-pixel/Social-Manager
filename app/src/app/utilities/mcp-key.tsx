"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, Copy, Check, RefreshCw, Trash2, Loader2 } from "lucide-react";
import { safeJson } from "@/lib/req-body";
import styles from "./utilities.module.css";

// "Kết nối Claude (MCP)": the user's MCP key and how to plug the website into Claude Code or
// claude.ai, so Claude can list accounts and run the browser features for this user.
export default function McpKeyCard() {
  const [exists, setExists] = useState<boolean | null>(null);
  const [key, setKey] = useState<string | null>(null); // plaintext, only right after generating
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
    void fetch("/api/mcp/key", { cache: "no-store" }).then(safeJson<{ exists: boolean }>).then((d) => setExists(!!d.exists)).catch(() => setExists(false));
  }, []);

  const rotate = useCallback(async () => {
    if (exists && !confirm("Tạo key mới? Claude đang dùng key cũ sẽ mất kết nối cho tới khi bạn cập nhật key mới.")) return;
    setBusy(true);
    try {
      const d = await safeJson<{ key?: string }>(await fetch("/api/mcp/key", { method: "POST" }));
      if (d.key) { setKey(d.key); setExists(true); }
    } finally { setBusy(false); }
  }, [exists]);

  const revoke = useCallback(async () => {
    if (!confirm("Thu hồi MCP key? Claude sẽ không điều khiển được website nữa.")) return;
    setBusy(true);
    try { await fetch("/api/mcp/key", { method: "DELETE" }); setExists(false); setKey(null); } finally { setBusy(false); }
  }, []);

  const copy = (text: string, which: string) => {
    void navigator.clipboard.writeText(text).then(() => { setCopied(which); setTimeout(() => setCopied(null), 1500); });
  };

  const url = `${origin}/api/mcp`;
  const shownKey = key ?? "<MCP_KEY>";
  const claudeCode = `claude mcp add --transport http social-manager ${url} --header "Authorization: Bearer ${shownKey}"`;
  const connectorUrl = `${url}?key=${shownKey}`;
  const Row = ({ label, value, id, secret = false }: { label: string; value: string; id: string; secret?: boolean }) => (
    <div className={styles.field}>
      <label>{label}</label>
      <div className={styles.copyRow}>
        <code className={secret ? styles.secret : undefined}>{value}</code>
        <button type="button" className="btn btn-quiet" disabled={!origin} onClick={() => copy(value, id)} aria-label={`Sao chép ${label}`}>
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
        Cho <strong>Claude</strong> (Claude Code hoặc claude.ai) xem tài khoản TikTok, máy Windows, trạng thái trình duyệt và
        <strong> chạy các thao tác</strong>: mở/đóng trình duyệt, đăng bài theo kịch bản, ẩn bài, lướt feed, đổi username, chia proxy,
        đăng ký tài khoản. Claude làm được đúng những gì bạn làm được trên web, với dữ liệu của bạn.
      </p>

      <Row label="Địa chỉ MCP" value={url} id="url" />
      {key ? (
        <Row label="MCP key — chỉ hiện lần này, hãy sao chép ngay" value={key} id="key" secret />
      ) : (
        <p className={styles.notice}>
          {exists === null ? "Đang kiểm tra…" : exists ? "Bạn đã có MCP key. Tạo lại nếu bị lộ hoặc quên — key cũ sẽ ngừng hoạt động." : "Chưa có MCP key. Tạo một key để kết nối Claude."}
        </p>
      )}
      <div className={styles.row}>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void rotate()}>
          {busy ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}{exists ? "Tạo lại key" : "Tạo MCP key"}
        </button>
        {exists && (
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void revoke()}>
            <Trash2 size={16} />Thu hồi
          </button>
        )}
      </div>

      <ol className={styles.steps} style={{ marginTop: 18 }}>
        <li><strong>Claude Code</strong><p>Chạy lệnh này trong terminal{key ? "" : " (thay <MCP_KEY> bằng key của bạn)"}:</p></li>
      </ol>
      <Row label="Lệnh thêm MCP" value={claudeCode} id="cc" secret={!!key} />
      <ol className={styles.steps} start={2}>
        <li><strong>claude.ai</strong><p>Settings → <b>Connectors</b> → <b>Add custom connector</b>, dán địa chỉ này (đã kèm key):</p></li>
      </ol>
      <Row label="URL connector" value={connectorUrl} id="ai" secret={!!key} />
      <p className={styles.notice}>
        Key cho phép điều khiển mọi thao tác như chính bạn — giữ kín, không gửi cho người khác. Ẩn bài và đổi username thay đổi tài khoản
        thật; Claude được dặn hỏi lại bạn trước khi làm. Thu hồi key bất cứ lúc nào để cắt kết nối.
      </p>
    </aside>
  );
}
