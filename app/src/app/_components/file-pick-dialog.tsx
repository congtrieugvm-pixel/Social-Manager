"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, RotateCw, Wand2 } from "lucide-react";
import { postJson, safeJson } from "@/lib/req-body";
import { MAX_FILES_PER_ACCOUNT, autoFill, fileOwners, togglePick, type FilePicks, type FolderFile } from "@/lib/folder-files";

// "Chọn file cho từng tài khoản": the Windows machine lists the unposted videos of the scenario's
// folder; the user picks an account on the left and ticks its videos on the right. Each video goes
// to one account only.

interface Listing { state: string; errorCode: string | null; files: FolderFile[]; total: number; used: number }
const WAIT_MS = 120_000;
const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

export function FilePickDialog({ accounts, deviceId, deviceName, scenarioId, perAccount, initial, onClose, onSave }: {
  accounts: Array<{ id: number; username: string }>; deviceId: string; deviceName: string; scenarioId: number;
  /** The scenario's posts per account: how many files "Điền tự động" gives each account. */
  perAccount: number;
  initial: FilePicks; onClose: () => void; onSave: (picks: FilePicks) => void;
}) {
  const [list, setList] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picks, setPicks] = useState<FilePicks>(() => Object.fromEntries(accounts.map((a) => [a.id, initial[a.id] ?? []])));
  const [active, setActive] = useState(accounts[0]?.id ?? 0);
  const [search, setSearch] = useState("");
  const round = useRef(0); // only the newest request may fill the list

  const load = useCallback(async () => {
    const mine = ++round.current;
    const current = () => round.current === mine;
    setList(null); setError(null);
    try {
      const asked = await safeJson<{ jobId: string }>(await postJson("/api/browser/files/list", { deviceId, scenarioId }));
      if (!current()) return;
      if (asked.error) { setError(asked.error); return; }
      const until = Date.now() + WAIT_MS;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 1500));
        if (!current()) return;
        const res = await fetch(`/api/browser/files?job=${asked.jobId}`, { cache: "no-store" });
        const data = await safeJson<Listing>(res);
        if (!current()) return;
        if (data.error) { if (res.status >= 500) continue; setError(data.error); return; }
        if (data.state === "done") {
          // Files posted or removed since they were picked are dropped from the picks.
          const names = new Set(data.files.map((f) => f.name));
          setPicks((p) => Object.fromEntries(Object.entries(p).map(([id, v]) => [id, v.filter((n) => names.has(n))])));
          setList(data); return;
        }
        // A long list arrives in parts: show what is here already.
        if (data.state === "running" && data.files.length) setList(data);
        if (!["queued", "claimed", "running"].includes(data.state)) {
          setError(data.errorCode === "FOLDER_INVALID" ? "Không tìm thấy thư mục của kịch bản trên máy Windows" : "Máy Windows không đọc được danh sách video"); return;
        }
      }
      setError("Máy Windows chưa trả lời — kiểm tra chương trình đang chạy rồi tải lại");
    } catch { if (current()) setError("Mất kết nối — thử tải lại"); }
  }, [deviceId, scenarioId]);
  useEffect(() => { void load(); return () => { round.current++; }; }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const owners = useMemo(() => fileOwners(picks), [picks]);
  const nameOf = useMemo(() => new Map(accounts.map((a) => [a.id, a.username])), [accounts]);
  const loading = !!list && list.state !== "done" && !error;
  const needle = search.trim().toLowerCase();
  const shown = list?.files.filter((f) => f.name.toLowerCase().includes(needle)) ?? [];
  const mine = picks[active] ?? [];
  const chosen = accounts.reduce((n, a) => n + (picks[a.id]?.length ?? 0), 0);
  const ready = accounts.filter((a) => picks[a.id]?.length).length;

  return createPortal(
    <div className="modal-overlay" style={{ zIndex: 70 }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal fp-modal" role="dialog" aria-modal="true" aria-labelledby="fp-title">
        <h2 id="fp-title" className="h2-serif">Chọn file cho từng tài khoản</h2>
        <p className="dialog-msg">Bấm một tài khoản bên trái, rồi tick video bên phải. Nhiều video thì đăng theo thứ tự tick; mỗi video chỉ dành cho một tài khoản.</p>
        <div className="fp-cols">
          <div className="fp-col">
            <div className="fp-bar">
              <button type="button" className="btn" disabled={!list?.files.length} title="Tài khoản chưa đủ video được thêm các video tiếp theo trong thư mục; file bạn đã chọn giữ nguyên"
                onClick={() => setPicks((p) => autoFill(p, accounts.map((a) => a.id), list!.files, perAccount))}><Wand2 size={14} aria-hidden="true" />Điền tự động ({perAccount} video/TK)</button>
            </div>
            <div className="fp-list" role="group" aria-label="Tài khoản">
              {accounts.map((a) => {
                const names = picks[a.id] ?? [];
                return (
                  <button key={a.id} type="button" className={`fp-acc${a.id === active ? " on" : ""}`} aria-pressed={a.id === active} onClick={() => setActive(a.id)}>
                    <b>@{a.username}</b>
                    {names.length ? names.map((n, i) => <small key={n} title={n}>{names.length > 1 ? `${i + 1}. ` : ""}{n}</small>) : <small>Chưa chọn file</small>}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="fp-col">
            <div className="fp-bar">
              <input className="input" type="search" value={search} placeholder="Tìm tên file" aria-label="Tìm tên file" onChange={(e) => setSearch(e.target.value)} />
              <button type="button" className="btn btn-quiet btn-icon" title="Tải lại danh sách" aria-label="Tải lại danh sách" disabled={(!list || loading) && !error} onClick={() => void load()}><RotateCw size={14} aria-hidden="true" /></button>
            </div>
            <div className="fp-list" role="group" aria-label={`Video cho @${nameOf.get(active) ?? ""}`}>
              {error ? <p className="fp-empty" role="alert">{error}</p>
                : !list ? <p className="fp-empty" role="status"><Loader2 size={14} className="spin" aria-hidden="true" /> Đang đọc thư mục trên máy {deviceName} (có thể mất 15 giây)…</p>
                : !shown.length ? <p className="fp-empty">{list.files.length ? "Không có file nào khớp." : "Thư mục không còn video chưa đăng."}</p>
                : shown.map((f) => {
                  const owner = owners.get(f.name);
                  const other = owner !== undefined && owner !== active;
                  const off = other || (owner === undefined && mine.length >= MAX_FILES_PER_ACCOUNT);
                  return (
                    <label key={f.name} className={`fp-file${off ? " off" : ""}`}>
                      <input type="checkbox" checked={owner === active} disabled={off} onChange={() => setPicks((p) => togglePick(p, active, f.name))} />
                      <span>{f.name}</span>
                      <small>{other ? `@${nameOf.get(owner!) ?? owner}` : size(f.size)}</small>
                    </label>
                  );
                })}
            </div>
          </div>
        </div>
        <p className="ps-summary" role="status">
          Đã chọn <b>{chosen}</b> video cho <b>{ready}/{accounts.length}</b> tài khoản.
          {list && list.used > 0 ? ` ${list.used} video đã đăng không hiện trong danh sách.` : ""}
          {loading ? ` Đang tải danh sách: ${list!.files.length}/${list!.total} video…` : ""}
          {list && !loading && list.total > list.files.length ? ` Thư mục có ${list.total} video, chỉ hiện ${list.files.length} video đầu.` : ""}
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>Hủy</button>
          <button type="button" className="btn btn-primary" disabled={!list || !chosen} onClick={() => onSave(picks)}>Dùng các file này</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
