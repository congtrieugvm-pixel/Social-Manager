"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AtSign, BadgeDollarSign, ChevronDown, Clapperboard, Download, EyeOff, FileVideo, Globe, Loader2, Monitor, Pencil, Play, Send, ShieldCheck, Shuffle, Square } from "lucide-react";
import { postJson, safeJson } from "@/lib/req-body";
import { confirmDialog, notify } from "./notify";
import { PostDialog } from "./post-dialog";
import { FilePickDialog } from "./file-pick-dialog";
import { chunkByFiles, type FilePicks } from "@/lib/folder-files";
import { parsePostProgress, postProgressText } from "@/lib/post-progress";
import { AGENT_RELEASE, agentOutdated } from "@/lib/agent-release";
import { REWARDS_LABEL, rewardsBadgeText, type RewardsDetail, type RewardsStatus } from "@/lib/rewards";

// Browser actions for the TikTok accounts table: open the account's Camoufox
// window on a connected Windows machine, close it, or "Ẩn bài" (switch every
// public post to Only me). Setup — proxies, machines, history — stays on /browser.

type Kind = "open" | "close" | "hide" | "feed" | "post" | "rename" | "rewards";
interface Device { id: string; name: string; version: string; lastSeenAt: number; maxWindows?: number }
/** loggedInAt: when this profile last signed in to TikTok (null = no saved login). */
interface Profile { accountId: number; deviceId: string; status: string; updatedAt: number; loggedInAt?: number | null }
interface Job { id: string; kind: string; accountId: number | null; state: string; error: string | null; result: string | null; step?: string | null; createdAt: number }
/** The login / sign-up step a window is at (agent reports it while the window opens). */
const LOGIN_STEP_TEXT: Record<string, string> = {
  proxy: "Kiểm tra proxy", session: "Kiểm tra đăng nhập đã lưu", login: "Đăng nhập", captcha: "Chờ bạn giải captcha",
  code_wait: "Chờ mã email", code_resend: "Gửi lại mã email", code_typed: "Đã nhập mã", code_none: "Không nhận được mã email",
  terms: "Đồng ý điều khoản", rejected: "TikTok từ chối", retry_wait: "Thử lại sau",
  signup: "Mở form đăng ký", birthday: "Chọn ngày sinh", fill: "Điền email + mật khẩu", send_code: "Bấm Gửi mã",
  next: "Bấm Next", username: "Bỏ qua đặt username", signed_in: "Đã đăng nhập", rename: "Đổi username", rewards: "Creator Rewards",
};
function loginStepText(job: Job | undefined, now: number): string | null {
  if (!job?.step) return null;
  try {
    const s = JSON.parse(job.step) as { name: string; detail?: string; at: number };
    if (now - s.at > 20 * 60) return null; // stale
    const text = LOGIN_STEP_TEXT[s.name] ?? s.name;
    return s.detail ? `${text} · ${s.detail}` : text;
  } catch { return null; }
}
interface Proxy { id: number; name: string; enabled: number; groupName?: string | null }
interface State { now: number; owner: number; devices: Device[]; profiles: Profile[]; jobs: Job[]; proxies?: Proxy[] }
interface HideResult { changed: number; skipped: number; message: string; status: string | null }

const ACTIVE = ["queued", "claimed", "running"];
/** Tasks that can close their account's window when they end ("Đóng khi xong"). */
const WORK_KINDS: Kind[] = ["post", "hide", "feed", "rename", "rewards"];
const CLOSE_KEY = "sm_browser_close_when_done";
const OPEN_STATUSES = ["starting", "open", "needs_verification", "unverified", "logged_in", "wrong_account"];
const STATUS_LABEL: Record<string, string> = {
  starting: "Đang mở trình duyệt", open: "Đã mở", needs_verification: "Cần xác minh", unverified: "Chưa xác minh tài khoản",
  logged_in: "Đã đăng nhập", wrong_account: "Nhầm tài khoản",
};
const ERROR_TEXT: Record<string, string> = {
  HIDE_MANUAL: "Chưa vào được TikTok Studio đúng tài khoản — kiểm tra cửa sổ rồi chạy lại",
  REWARDS_MANUAL: "Chưa đăng nhập được nên chưa xem được Creator Rewards — mở trình duyệt kiểm tra rồi chạy lại",
  REWARDS_FAILED: "TikTok Studio không trả về trạng thái Creator Rewards — chạy lại sau",
  HIDE_FAILED: "Chưa ẩn hết bài — chạy lại, bài đã riêng tư sẽ được bỏ qua",
  CLOSED: "Cửa sổ bị đóng trước khi xong", INTERRUPTED: "Đã dừng giữa chừng", CONFIG_CHANGED: "Cấu hình đổi — gửi lại lệnh",
  PROFILE_BUSY: "Hồ sơ đang bận hoặc còn khóa", RENAME_TAKEN: "Username đã có người dùng (đã thử thêm số)", RENAME_LIMIT: "TikTok chỉ cho đổi username 30 ngày một lần", RENAME_FAILED: "Không đổi được username", WRONG_PASSWORD: "Sai mật khẩu (TikTok báo cho cả username lẫn email) — đã đóng cửa sổ. Sửa mật khẩu đã lưu rồi thử lại.", PROXY_FAILED: "Proxy của tài khoản không dùng được nên không mở được trình duyệt — kiểm tra hoặc đổi proxy rồi chạy lại", PROXY_AUTH: "Proxy từ chối đăng nhập (hết hạn hoặc sai username/mật khẩu) — gia hạn hoặc đổi proxy rồi chạy lại", PROXY_DOWN: "Máy chủ proxy không phản hồi — đổi proxy khác hoặc hỏi bên bán proxy", BROWSER_FAILED: "Không mở được trình duyệt",
  POST_MANUAL: "Chưa đăng nhập được hoặc không vào được trang đăng bài — mở trình duyệt kiểm tra rồi đăng lại",
  POST_UNKNOWN: "Đã bấm Đăng nhưng chưa thấy TikTok xác nhận — kiểm tra trang cá nhân trước khi đăng lại",
  POST_SCHEDULE_MANUAL: "Không đặt được giờ lên lịch — đã dừng để không đăng sai giờ",
  FOLDER_EMPTY: "Thư mục đã hết video chưa đăng", FOLDER_INVALID: "Không tìm thấy thư mục trên máy Windows",
  FILE_MISSING: "Không còn file đã chọn trong thư mục — chọn lại file", FILE_USED: "File đã chọn đã được đăng rồi — chọn file khác",
  UPLOAD_FAILED: "TikTok tải video lên không được (đã tự thử lại) hoặc quá chậm — thường do mạng/proxy; video được trả lại hàng chờ để đăng lần sau",
};
/** Shown in the pill itself: the task is fine, the account's proxy is not. */
const proxyNote = (error?: string | null) => (error?.startsWith("PROXY_") ? " · lỗi proxy" : "");
const KIND_TEXT: Record<Kind, string> = { open: "mở trình duyệt", close: "đóng trình duyệt", hide: "ẩn bài", feed: "lướt feed", post: "đăng bài", rename: "đổi username", rewards: "kiểm tra Creator Rewards" };
interface PostResult { posted: number; total: number; error?: string; step?: string }
function parsePost(job?: Job): PostResult | null {
  if (!job?.result) return null;
  try { return JSON.parse(job.result) as PostResult; } catch { return null; }
}

const versionAtLeast = (v: string, min: [number, number, number]) => {
  if (!/^\d+\.\d+\.\d+$/.test(v)) return false;
  const p = v.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (p[i] !== min[i]) return p[i] > min[i];
  return true;
};
function parseHide(job?: Job): HideResult | null {
  if (!job?.result) return null;
  try { return JSON.parse(job.result) as HideResult; } catch { return null; }
}
interface FeedResult { watched: number; liked: number; message: string; status: string | null }
function parseFeed(job?: Job): FeedResult | null {
  if (!job?.result) return null;
  try { return JSON.parse(job.result) as FeedResult; } catch { return null; }
}

export interface AccountBrowserView {
  tone: "good" | "warn" | "danger" | "neutral";
  label: string;
  detail?: string;
  busy: boolean;
  hasWindow: boolean;
  hiding: boolean;
  feeding?: boolean;
  /** Jobs the machine has not picked up yet; "Đóng" cancels them instead of closing a window. */
  pendingJobIds: string[];
}

/** One poll for the whole table. Fast while something is moving, slow when idle, paused in background tabs. */
export function useTikTokBrowser(usernames: (id: number) => string | undefined) {
  const [state, setState] = useState<State | null>(null);
  const [deviceId, setDeviceIdState] = useState("");
  const [sending, setSending] = useState<Kind | null>(null);
  // "Đóng khi xong": each account's window closes once its post / hide / feed ends (remembered per browser).
  const [closeWhenDone, setCloseWhenDoneState] = useState(false);
  useEffect(() => { try { setCloseWhenDoneState(localStorage.getItem(CLOSE_KEY) === "1"); } catch { /* storage blocked */ } }, []);
  const setCloseWhenDone = useCallback((v: boolean) => { setCloseWhenDoneState(v); try { localStorage.setItem(CLOSE_KEY, v ? "1" : "0"); } catch { /* storage blocked */ } }, []);
  const picked = useRef(false);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/browser/state", { cache: "no-store" });
    if (!res.ok) return;
    const data = await safeJson<State>(res);
    if (data.error) return;
    setState(data);
    if (!picked.current) {
      const online = data.devices.filter((d) => d.lastSeenAt >= data.now - 60);
      let saved: string | null = null;
      try { saved = localStorage.getItem(`browser-device-${data.owner}`); } catch { /* storage blocked */ }
      const choice = data.devices.find((d) => d.id === saved)?.id ?? (online.length === 1 ? online[0].id : "");
      if (choice) { picked.current = true; setDeviceIdState(choice); }
    }
  }, []);

  const moving = !!state && (state.jobs.some((j) => ACTIVE.includes(j.state)) || state.profiles.some((p) => p.status === "starting"));
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!live) return;
      if (!document.hidden) await refresh().catch(() => {});
      if (live) timer = setTimeout(tick, moving ? 3000 : 15000);
    };
    void tick();
    return () => { live = false; clearTimeout(timer); };
  }, [refresh, moving]);

  const setDeviceId = useCallback((id: string) => {
    picked.current = true;
    setDeviceIdState(id);
    if (state) try { localStorage.setItem(`browser-device-${state.owner}`, id); } catch { /* storage blocked */ }
  }, [state]);

  const online = useMemo(() => state?.devices.filter((d) => d.lastSeenAt >= state.now - 60) ?? [], [state]);
  const device = online.find((d) => d.id === deviceId) ?? null;

  const views = useMemo(() => {
    const map = new Map<number, AccountBrowserView>();
    if (!state) return map;
    const profiles = new Map(state.profiles.map((p) => [p.accountId, p]));
    const latest = new Map<string, Job>(); // newest job per account+kind (jobs come newest first)
    // Cancelled/expired jobs never ran: keep showing the last real outcome instead.
    for (const j of state.jobs) if (j.accountId != null && !["cancelled", "expired"].includes(j.state) && !latest.has(`${j.accountId}:${j.kind}`)) latest.set(`${j.accountId}:${j.kind}`, j);
    const ids = new Set<number>([...profiles.keys(), ...state.jobs.map((j) => j.accountId).filter((v): v is number => v != null)]);
    for (const id of ids) {
      const profile = profiles.get(id);
      const hide = latest.get(`${id}:hide`);
      const open = latest.get(`${id}:open`);
      const feed = latest.get(`${id}:feed`);
      const rename = latest.get(`${id}:rename`);
      const rewards = latest.get(`${id}:rewards`);
      const rewardsActive = !!rewards && ACTIVE.includes(rewards.state);
      const rewardsFailed = !!rewards && rewards.state === "error" && rewards.createdAt > state.now - 6 * 3600;
      const rewardsError = (rewards?.error && ERROR_TEXT[rewards.error]) || undefined;
      const renameActive = !!rename && ACTIVE.includes(rename.state);
      const feedActive = !!feed && ACTIVE.includes(feed.state);
      // The post running now (with its live progress) wins over newer ones queued behind it.
      const posts = state.jobs.filter((j) => j.accountId === id && j.kind === "post");
      const postRunning = posts.find((j) => j.state === "running");
      const postsWaiting = posts.filter((j) => ["queued", "claimed"].includes(j.state)).length;
      const post = postRunning ?? latest.get(`${id}:post`);
      const postActive = !!post && ACTIVE.includes(post.state);
      const pr = parsePost(post);
      const fr = parseFeed(feed);
      const hideActive = !!hide && ACTIVE.includes(hide.state);
      const hasWindow = !!profile && OPEN_STATUSES.includes(profile.status);
      const r = parseHide(hide);
      const pendingJobIds = state.jobs.filter((j) => j.accountId === id && ["queued", "claimed"].includes(j.state) && j.kind !== "close").map((j) => j.id);
      // The step of the login / sign-up in progress (from the job that is opening this window).
      const stepText = loginStepText(state.jobs.find((j) => j.accountId === id && j.state === "running" && j.step), state.now);
      let view: AccountBrowserView | null = null;
      if (renameActive) {
        view = { tone: "warn", busy: true, hasWindow, hiding: false, pendingJobIds,
          label: rename!.state === "running" ? `Đang đổi username${stepText ? ` · ${stepText}` : ""}` : "Chờ máy đổi username",
          detail: "TikTok chỉ cho đổi username 30 ngày một lần" };
      } else if (rewardsActive && rewards!.state === "running") {
        // The step already starts with "Creator Rewards ·" once the page is being read.
        view = { tone: "warn", busy: true, hasWindow, hiding: false, pendingJobIds,
          label: stepText ? `Đang kiểm tra · ${stepText}` : "Đang kiểm tra Creator Rewards", detail: "Chỉ đọc trang Kiếm tiền trong TikTok Studio, không bấm gì" };
      } else if (feedActive) {
        view = { tone: "warn", busy: true, hasWindow, hiding: false, feeding: true, pendingJobIds,
          label: feed!.state === "running" ? (fr ? `Đang lướt feed · ${fr.watched} xem, ${fr.liked} tim` : "Đang lướt feed") : "Chờ máy lướt feed",
          detail: fr?.message || "Máy Windows rảnh có thể mất 15 giây để nhận lệnh" };
      } else if (hideActive) {
        view = { tone: "warn", busy: true, hasWindow, hiding: true, pendingJobIds,
          label: hide!.state === "running" ? (r ? `Đang ẩn bài · ${r.changed} đã ẩn` : "Đang ẩn bài") : "Chờ máy ẩn bài",
          detail: r?.message || "Máy Windows rảnh có thể mất 15 giây để nhận lệnh" };
      } else if (postActive) {
        const live = postProgressText(post!.state, parsePostProgress(post!.result), postRunning && post!.state !== "running" ? 1 : 0);
        const more = postRunning && postsWaiting ? ` · +${postsWaiting} lượt chờ` : "";
        const opening = stepText && (!pr?.step || ["window", "login"].includes(pr.step)) ? ` · ${stepText}` : "";
        view = { tone: "warn", busy: true, hasWindow, hiding: false, pendingJobIds,
          label: (live || "Đang đăng bài") + opening + more,
          detail: post!.state === "running" ? "Đăng trong cửa sổ của tài khoản; cửa sổ giữ mở sau khi đăng xong" : "Máy rảnh có thể mất 15 giây để nhận lệnh" };
      } else if (open && ["queued", "claimed"].includes(open.state)) {
        view = { tone: "warn", busy: true, hasWindow, hiding: false, pendingJobIds, label: "Chờ máy mở trình duyệt" };
      } else if (rewardsActive) {
        view = { tone: "warn", busy: true, hasWindow, hiding: false, pendingJobIds, label: "Chờ máy kiểm tra Creator Rewards", detail: "Máy làm lần lượt theo số cửa sổ tối đa" };
      } else if (hasWindow) {
        view = { tone: profile!.status === "logged_in" ? "good" : profile!.status === "starting" ? "warn" : "danger", busy: profile!.status === "starting",
          hasWindow, hiding: false, pendingJobIds,
          label: (STATUS_LABEL[profile!.status] ?? profile!.status) + (stepText && profile!.status !== "logged_in" ? ` · ${stepText}` : "") + (rewardsFailed ? " · lỗi Creator Rewards" : ""),
          detail: rewardsFailed ? rewardsError : profile!.status === "needs_verification" ? "Hoàn tất CAPTCHA/OTP trong cửa sổ trình duyệt" : stepText ?? undefined };
      } else if (rewardsFailed) {
        view = { tone: "danger", busy: false, hasWindow, hiding: false, pendingJobIds, label: "Kiểm tra Creator Rewards lỗi" + proxyNote(rewards!.error), detail: rewardsError };
      } else if (hide && r) {
        view = hide.state === "done"
          ? { tone: "good", busy: false, hasWindow, hiding: false, pendingJobIds, label: `Đã ẩn bài · ${r.changed} bài`, detail: `${r.skipped} bài vốn đã riêng tư` }
          : { tone: "danger", busy: false, hasWindow, hiding: false, pendingJobIds, label: "Ẩn bài chưa xong", detail: (hide.error && ERROR_TEXT[hide.error]) || r.message };
      } else if (hide && hide.state === "error") {
        view = { tone: "danger", busy: false, hasWindow, hiding: false, pendingJobIds, label: "Ẩn bài lỗi" + proxyNote(hide.error), detail: (hide.error && ERROR_TEXT[hide.error]) || undefined };
      } else if (post && post.state === "done") {
        const full = !pr || pr.posted >= pr.total;
        view = { tone: full ? "good" : "warn", busy: false, hasWindow, hiding: false, pendingJobIds,
          label: pr ? `Đã đăng ${pr.posted}/${pr.total} bài` : "Đã đăng bài",
          detail: !full && pr?.error ? `Dừng sớm: ${ERROR_TEXT[pr.error] ?? pr.error}` : undefined };
      } else if (rename && rename.state === "done" && rename.createdAt > state.now - 6 * 3600) {
        let handle = ""; try { handle = (JSON.parse(rename.result ?? "{}") as { handle?: string }).handle ?? ""; } catch { /* old row */ }
        view = { tone: "good", busy: false, hasWindow, hiding: false, pendingJobIds, label: handle ? `Đã đổi username → @${handle}` : "Đã đổi username" };
      } else if (rename && rename.state === "error" && rename.createdAt > state.now - 6 * 3600) {
        view = { tone: "danger", busy: false, hasWindow, hiding: false, pendingJobIds, label: "Đổi username lỗi" + proxyNote(rename.error), detail: (rename.error && ERROR_TEXT[rename.error]) || undefined };
      } else if (post && post.state === "error") {
        view = { tone: "danger", busy: false, hasWindow, hiding: false, pendingJobIds, label: "Đăng bài lỗi" + proxyNote(post.error), detail: (post.error && ERROR_TEXT[post.error]) || undefined };
      }
      if (view) map.set(id, view);
    }
    return map;
  }, [state]);

  /** Queue a job for each account (20 per request, as the server allows). */
  const run = useCallback(async (kind: Kind, ids: number[], extra: Record<string, unknown> = {}, quiet = false): Promise<{ sent: number; failed: string[] } | undefined> => {
    if (!ids.length || sending) return;
    if (!device) { notify.warn("Chưa có máy Windows online. Mở chương trình trên máy Windows rồi thử lại."); return; }
    let targets = ids;
    let cancelled = 0;
    if (kind === "close") {
      // Not picked up yet → cancel the queued job; a window that exists (or a running hide) → close it.
      const pending = ids.flatMap((id) => views.get(id)?.pendingJobIds ?? []);
      targets = ids.filter((id) => { const v = views.get(id); return !!v && (v.hasWindow || (v.hiding && !v.pendingJobIds.length)); });
      if (!targets.length && !pending.length) { notify.info("Các tài khoản đã chọn không có cửa sổ hay lệnh nào đang chạy."); return; }
      setSending(kind);
      try {
        for (const id of pending) {
          const res = await postJson("/api/browser/jobs/cancel", { id });
          if (res.ok) cancelled++;
        }
      } finally { setSending(null); }
      if (cancelled) notify.success(`Đã hủy ${cancelled} lệnh chưa chạy.`);
      if (!targets.length) { await refresh().catch(() => {}); return; }
    }
    if (kind === "hide" && !quiet) {
      if (!versionAtLeast(device.version, [1, 0, 4])) { notify.warn("Cập nhật chương trình Windows lên 1.0.4 để dùng Ẩn bài."); return; }
      const who = targets.length === 1 ? `@${usernames(targets[0]) ?? targets[0]}` : `${targets.length} tài khoản`;
      const ok = await confirmDialog({
        title: "Ẩn bài sang Chỉ mình tôi",
        message: `Máy ${device.name} sẽ mở TikTok Studio và chuyển TOÀN BỘ bài công khai của ${who} sang Chỉ mình tôi. Bài đã riêng tư giữ nguyên. Bấm “Đóng” để dừng giữa chừng.`,
        confirmLabel: "Ẩn bài",
      });
      if (!ok) return;
    }
    if (kind === "feed" && !quiet) {
      if (!versionAtLeast(device.version, [1, 0, 12])) { notify.warn("Cập nhật chương trình Windows lên 1.0.12 để dùng Lướt feed."); return; }
      const who = targets.length === 1 ? `@${usernames(targets[0]) ?? targets[0]}` : `${targets.length} tài khoản`;
      const minutes = Math.round((Number(extra.durationMs) || 5 * 60 * 1000) / 60000);
      const ok = await confirmDialog({
        title: "Lướt feed như người thật",
        message: `Máy ${device.name} sẽ mở For You của ${who} và tự lướt ~${minutes} phút: xem video theo nhịp người thật, thỉnh thoảng thả tim, con trỏ chuột di chuyển trên trình duyệt. Bấm “Đóng” để dừng.`,
        confirmLabel: "Bắt đầu lướt",
      });
      if (!ok) return;
    }
    if (kind === "post" && !versionAtLeast(device.version, [1, 0, 21])) { notify.warn("Cập nhật chương trình Windows lên 1.0.21 để đăng bài (giữ cửa sổ, đăng tiếp trong cùng cửa sổ)."); return; }
    setSending(kind);
    const failed: string[] = [];
    let sent = 0;
    try {
      // "Chọn file": each request carries only its own accounts' files.
      const files = extra.files as FilePicks | undefined;
      const chunks: number[][] = files ? chunkByFiles(targets, files) : [];
      if (!files) for (let i = 0; i < targets.length; i += 20) chunks.push(targets.slice(i, i + 20));
      for (const chunk of chunks) {
        const body = { kind, ids: chunk, deviceId: device.id, autofill: true, ...(WORK_KINDS.includes(kind) && closeWhenDone ? { closeWhenDone: true } : {}), ...extra, ...(files ? { files: Object.fromEntries(chunk.map((id) => [id, files[id]])) } : {}) };
        let res = await postJson("/api/browser/jobs", body);
        // Cloudflare may stop a request that runs over the Free plan's CPU limit (HTML 502/503).
        // The server only writes jobs at the very end and de-duplicates them, so one retry is safe.
        if (res.status === 502 || res.status === 503) { await new Promise((r) => setTimeout(r, 1500)); res = await postJson("/api/browser/jobs", body); }
        const data = await safeJson<{ results: { id: number; ok: boolean; error?: string }[] }>(res);
        if (data.error) { failed.push(data.error); continue; }
        for (const r of data.results) r.ok ? sent++ : failed.push(`@${usernames(r.id) ?? r.id}: ${r.error}`);
      }
    } finally {
      setSending(null);
    }
    if (quiet) { await refresh().catch(() => {}); return { sent, failed }; }
    if (sent) notify.success(kind === "post"
      ? `Đã gửi lệnh đăng bài cho ${sent} tài khoản. Máy sẽ tự mở trình duyệt (dùng đăng nhập đã lưu) và đăng${closeWhenDone ? ", xong thì tự đóng cửa sổ" : ", cửa sổ giữ lại để đăng tiếp"}.`
      : `Đã gửi lệnh ${KIND_TEXT[kind]} cho ${sent} tài khoản${kind === "close" ? "" : ". Máy rảnh có thể mất 15 giây để nhận"}.`);
    if (failed.length) notify.error(failed.slice(0, 3).join(" · ") + (failed.length > 3 ? ` · và ${failed.length - 3} lỗi khác` : ""));
    await refresh().catch(() => {});
  }, [device, sending, usernames, views, refresh, closeWhenDone]);

  /** Each account's browser profile (if it ever had one), for the icon next to the username. */
  const profiles = useMemo(() => new Map((state?.profiles ?? []).map((p) => [p.accountId, p])), [state]);

  /** Changes whenever a Creator Rewards check finishes: the table then reloads the saved states. */
  const rewardsDone = useMemo(() => (state?.jobs ?? []).filter((j) => j.kind === "rewards" && j.state === "done").map((j) => j.id).sort().join(","), [state]);

  return { rewardsDone, state, online, device, deviceId, setDeviceId, views, profiles, run, sending, closeWhenDone, setCloseWhenDone, usernames };
}
export type TikTokBrowser = ReturnType<typeof useTikTokBrowser>;

/** Selection-bar group: machine picker + Mở / Đăng bài / Ẩn bài / Lướt feed / Đóng. */
export function BrowserBulkActions({ browser, ids }: { browser: TikTokBrowser; ids: number[] }) {
  const { state, online, device, deviceId, setDeviceId, run, sending } = browser;
  const [spreading, setSpreading] = useState(false);
  // Proxy groups ("nhóm proxy") with how many of their proxies are on.
  const proxyGroups = useMemo(() => {
    const count = new Map<string, number>();
    for (const p of state?.proxies ?? []) if (p.groupName && p.enabled) count.set(p.groupName, (count.get(p.groupName) ?? 0) + 1);
    return [...count.entries()].sort(([a], [b]) => a.localeCompare(b, "vi"));
  }, [state]);
  /** "Chia proxy": each selected account gets its own proxy from the group, evenly. */
  const spread = async (groupName: string) => {
    if (!groupName || !ids.length) return;
    const n = proxyGroups.find(([g]) => g === groupName)?.[1] ?? 0;
    const ok = await confirmDialog({
      title: "Chia đều proxy",
      message: `Chia ${n} proxy của nhóm “${groupName}” cho ${ids.length} tài khoản đã chọn: mỗi tài khoản một proxy riêng, proxy đang có ít tài khoản nhất được chia trước. Áp dụng từ lần mở trình duyệt tới.`,
      confirmLabel: "Chia đều",
    });
    if (!ok) return;
    setSpreading(true);
    try {
      const res = await postJson("/api/browser/proxies/distribute", { groupName, ids });
      const data = await safeJson<{ assigned: number; proxies: number; split: { name: string; accounts: number }[] }>(res);
      if (!res.ok || data.error) { notify.error(data.error || "Không chia được proxy"); return; }
      notify.success(`Đã chia ${data.assigned} tài khoản cho ${data.proxies} proxy (${data.split.filter((s) => s.accounts).map((s) => `${s.name}: ${s.accounts}`).join(", ")}).`);
    } finally { setSpreading(false); }
  };
  const noMachine = !!state && !online.length;
  const reason = !state ? "Đang tải trạng thái máy Windows…" : noMachine ? "Chưa có máy Windows online" : !device ? "Chọn máy Windows" : "";
  const busy = (k: Kind) => sending === k;
  return (
    <div className="tb-actions" role="group" aria-label="Trình duyệt TikTok">
      {noMachine ? (
        <Link href="/browser" className="tb-device offline" title="Mở Quản lý trình duyệt để kết nối máy Windows">
          <Monitor size={14} aria-hidden="true" /> Chưa có máy online
        </Link>
      ) : null}
      {noMachine || (device && agentOutdated(device.version)) ? (
        <a className="tb-device tb-download" href={AGENT_RELEASE.url} rel="noopener"
          title={noMachine ? "Tải chương trình Windows, giải nén, mở Setup.vbs và đăng nhập bằng tài khoản website" : `Máy đang chạy v${device!.version} — tải bản ${AGENT_RELEASE.version}, chạy Stop.cmd, giải nén đè rồi mở Setup.vbs`}>
          <Download size={14} aria-hidden="true" />{noMachine ? "Tải chương trình Windows" : `Có bản mới ${AGENT_RELEASE.version}`}
        </a>
      ) : null}
      {noMachine ? null : online.length > 1 || (deviceId && !device) ? (
        <label className="tb-device">
          <span className={`tb-dot${device ? " on" : ""}`} aria-hidden="true" />
          <select aria-label="Máy Windows chạy trình duyệt" value={device ? deviceId : ""} onChange={(e) => setDeviceId(e.target.value)}>
            <option value="">Chọn máy…</option>
            {online.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
      ) : device ? (
        <span className="tb-device" title={`Windows · v${device.version}`}>
          <span className="tb-dot on" aria-hidden="true" />{device.name}
        </span>
      ) : null}
      <BrowserRunMenu browser={browser} ids={ids} reason={reason} />
      <label className="tb-device tb-spread" title={proxyGroups.length ? "Chia đều proxy của một nhóm proxy cho các tài khoản đã chọn" : "Chưa có nhóm proxy — thêm ở Quản lý trình duyệt › Proxy (ô Nhóm proxy)"}>
        {spreading ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Shuffle size={14} aria-hidden="true" />}
        <select aria-label="Chia đều nhóm proxy cho tài khoản đã chọn" value="" disabled={spreading || !proxyGroups.length} onChange={(e) => void spread(e.target.value)}>
          <option value="">Chia proxy…</option>
          {proxyGroups.map(([g, n]) => <option key={g} value={g}>{g} ({n} proxy)</option>)}
        </select>
      </label>
      <button className="btn btn-quiet" disabled={!!reason || !!sending} title={reason || "Đóng cửa sổ (dừng ẩn bài nếu đang chạy)"} onClick={() => void run("close", ids)}>
        {busy("close") ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <Square size={14} aria-hidden="true" />}Đóng
      </button>
    </div>
  );
}

const USERNAME_RULE = /^[A-Za-z0-9._]{2,24}$/;
type Feature = "rename" | "rewards" | "hide" | "post" | "feed";
/** "Mở trình duyệt ▾": open the selected accounts' browsers and, when ticked, run features in those
 *  windows — each feature's settings sit right under its tick. Queued in this order, one task per
 *  account at a time in the same window: open → đổi username → kiểm tra Creator Rewards → ẩn bài → đăng bài → lướt feed. */
function BrowserRunMenu({ browser, ids, reason }: { browser: TikTokBrowser; ids: number[]; reason: string }) {
  const { device, run, sending, closeWhenDone, setCloseWhenDone, usernames } = browser;
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [pick, setPick] = useState<Record<Feature, boolean>>({ rename: false, rewards: false, hide: false, post: false, feed: false });
  const [scenarios, setScenarios] = useState<Array<{ id: number; name: string; perAccount: number; folder: string }> | null>(null);
  const [scenarioId, setScenarioId] = useState<number | null>(null);
  const [editingScenario, setEditingScenario] = useState(false);
  // "Chọn file cho từng tài khoản": the picks belong to one scenario (folder) on one machine.
  const [pickFiles, setPickFiles] = useState(false);
  const [pickingFiles, setPickingFiles] = useState(false);
  const [picks, setPicks] = useState<FilePicks>({});
  const folder = scenarios?.find((s) => s.id === scenarioId)?.folder;
  useEffect(() => { setPicks({}); }, [scenarioId, folder, device?.id]);
  const [feedMin, setFeedMin] = useState(5);
  const [likePct, setLikePct] = useState(15);
  const [names, setNames] = useState("");
  const [prefix, setPrefix] = useState("");
  const wrap = useRef<HTMLDivElement>(null);

  const loadScenarios = useCallback(async (pickId?: number) => {
    const data = await safeJson<{ scenarios: Array<{ id: number; name: string; perAccount: number; folder: string }> }>(await fetch("/api/browser/scenarios", { cache: "no-store" }));
    const list = data.scenarios ?? [];
    setScenarios(list);
    setScenarioId((cur) => pickId ?? (list.some((s) => s.id === cur) ? cur : list[0]?.id ?? null));
  }, []);
  useEffect(() => { if (open && scenarios === null) void loadScenarios(); }, [open, scenarios, loadScenarios]);
  // Close on a click outside or Escape (not while the scenario dialog is on top).
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!editingScenario && !pickingFiles && wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !editingScenario && !pickingFiles) setOpen(false); };
    document.addEventListener("mousedown", down); window.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); window.removeEventListener("keydown", key); };
  }, [open, editingScenario, pickingFiles]);

  // Đổi username: one name per selected account, in order; missing ones = prefix + 4 random digits.
  const nameList = names.split(/\r?\n/).map((s) => s.trim().replace(/^@/, "")).filter(Boolean);
  const planned = ids.map((id, i) => ({ id, from: usernames(id) ?? `#${id}`, to: nameList[i] ?? (prefix.trim() ? `${prefix.trim()}####` : "") }));
  const renameProblem = !pick.rename ? null
    : planned.find((p) => !p.to) ? `Thiếu username mới cho @${planned.find((p) => !p.to)!.from} — thêm dòng hoặc điền tiền tố`
    : planned.find((p) => !USERNAME_RULE.test(p.to.replace(/#/g, "0"))) ? `Username “${planned.find((p) => !USERNAME_RULE.test(p.to.replace(/#/g, "0")))!.to}” không hợp lệ (2–24 ký tự: chữ, số, _ và .)`
    : null;
  const withFiles = ids.filter((id) => picks[id]?.length);
  const canPickFiles = !!device && versionAtLeast(device.version, [1, 0, 37]);
  const problem = renameProblem ?? (!pick.post ? null : !scenarioId ? "Chọn kịch bản đăng"
    : pickFiles && !canPickFiles ? "Cập nhật chương trình Windows lên 1.0.37 để chọn file cho từng tài khoản"
    : pickFiles && !withFiles.length ? "Chọn file cho ít nhất một tài khoản" : null);
  const toggle = (k: Feature) => setPick((p) => ({ ...p, [k]: !p[k] }));

  async function go() {
    if (!device || problem) { if (problem) notify.warn(problem); return; }
    if (pick.rename && !versionAtLeast(device.version, [1, 0, 34])) { notify.warn("Cập nhật chương trình Windows lên 1.0.34 để đổi username."); return; }
    if (pick.rewards && !versionAtLeast(device.version, [1, 0, 35])) { notify.warn("Cập nhật chương trình Windows lên 1.0.35 để kiểm tra Creator Rewards."); return; }
    const renameTo: Record<number, string> = {};
    for (const p of planned) renameTo[p.id] = p.to.replace(/#/g, () => String(Math.floor(Math.random() * 10)));
    setRunning(true);
    const done: string[] = [], errors: string[] = [];
    try {
      const step = async (label: string, kind: Kind, extra: Record<string, unknown>, targets = ids) => {
        const r = await run(kind, targets, extra, true);
        if (r?.sent) done.push(`${label} (${r.sent})`);
        if (r?.failed.length) errors.push(...r.failed.map((f) => `${label}: ${f}`));
        return !!r && !r.failed.length;
      };
      // Only the Creator Rewards check, closing each window after: the check opens and closes its own
      // windows, so any number of accounts goes through the machine's window limit by itself.
      const checkOnly = pick.rewards && closeWhenDone && !pick.rename && !pick.hide && !pick.post && !pick.feed;
      if (!checkOnly) await step("Mở trình duyệt", "open", { order: 0 });
      if (pick.rename) await step("Đổi username", "rename", { order: 1, renameTo });
      if (pick.rewards) await step("Kiểm tra Creator Rewards", "rewards", { order: 2 });
      if (pick.hide) await step("Ẩn bài", "hide", { order: 3 });
      if (pick.post) {
        const midnight = new Date(); midnight.setHours(0, 0, 0, 0); // times are this browser's local day
        const allSent = await step("Đăng bài", "post", { order: 4, scenarioId, dayEpoch: Math.floor(midnight.getTime() / 1000), ...(pickFiles ? { files: picks } : {}) }, pickFiles ? withFiles : ids);
        if (pickFiles && allSent) setPicks({}); // these files are taken now
      }
      if (pick.feed) await step("Lướt feed", "feed", { order: 5, durationMs: feedMin * 60000, likeRate: likePct / 100 });
    } finally { setRunning(false); }
    if (done.length) notify.success(`Đã gửi cho ${ids.length} tài khoản: ${done.join(" → ")}${closeWhenDone ? " · đóng cửa sổ khi xong" : ""}. Máy chạy lần lượt trong cùng cửa sổ.`);
    if (errors.length) notify.error(errors.slice(0, 3).join(" · ") + (errors.length > 3 ? ` · và ${errors.length - 3} lỗi khác` : ""));
    if (done.length) setOpen(false);
  }

  const busy = running || !!sending;
  return (
    <div className="tb-run" ref={wrap}>
      <button className="btn btn-primary" aria-expanded={open} aria-haspopup="dialog" disabled={!!reason || busy}
        title={reason || "Mở trình duyệt và chọn các việc chạy trong đó (đăng bài, ẩn bài, lướt feed, đổi username…)"} onClick={() => setOpen((o) => !o)}>
        {busy ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}Mở trình duyệt<ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className="tb-run-panel" role="dialog" aria-label="Mở trình duyệt và chạy tính năng">
          <div className="tb-run-head"><b>Mở trình duyệt cho {ids.length} tài khoản</b><small>Tick việc muốn chạy trong cửa sổ đó — chỉnh thông số ngay bên dưới.</small></div>
          <label className="tb-run-row on"><input type="checkbox" checked disabled /><Play size={14} aria-hidden="true" /><span>Mở trình duyệt<small>Dùng đăng nhập đã lưu, hoặc tự đăng nhập (lấy mã từ mail)</small></span></label>

          <label className={`tb-run-row${pick.rename ? " on" : ""}`}><input type="checkbox" checked={pick.rename} onChange={() => toggle("rename")} /><AtSign size={14} aria-hidden="true" /><span>Đổi username<small>TikTok chỉ cho đổi 30 ngày một lần; tên đã có người dùng thì tự thêm số</small></span></label>
          {pick.rename && <div className="tb-run-params">
            <label className="tb-run-field">Username mới (mỗi dòng 1 tên, theo thứ tự tài khoản đã chọn)
              <textarea className="input" rows={3} value={names} onChange={(e) => setNames(e.target.value)} placeholder={"ten.moi.1\nten_moi_2"} /></label>
            <label className="tb-run-field">Hoặc tiền tố (tự thêm 4 số cho tài khoản chưa có tên)
              <input className="input" value={prefix} maxLength={20} onChange={(e) => setPrefix(e.target.value.replace(/[^A-Za-z0-9._]/g, ""))} placeholder="vd: shop.hana" /></label>
            <ul className="tb-run-preview">{planned.slice(0, 4).map((p) => <li key={p.id}>@{p.from} → {p.to ? `@${p.to}` : <em>chưa có tên</em>}</li>)}{planned.length > 4 && <li>… và {planned.length - 4} tài khoản nữa</li>}</ul>
          </div>}

          <label className={`tb-run-row${pick.rewards ? " on" : ""}`}><input type="checkbox" checked={pick.rewards} onChange={() => toggle("rewards")} /><BadgeDollarSign size={14} aria-hidden="true" /><span>Kiểm tra Creator Rewards<small>Xem trạng thái kiếm tiền trong TikTok Studio — chỉ đọc, không bấm Join</small></span></label>
          {pick.rewards && !closeWhenDone && ids.length > (device?.maxWindows ?? 3) && <div className="tb-run-params">
            <small>Máy chỉ mở tối đa {device?.maxWindows ?? 3} cửa sổ cùng lúc. Tick “Đóng cửa sổ khi xong” để kiểm tra lần lượt hết {ids.length} tài khoản.</small>
          </div>}

          <label className={`tb-run-row${pick.hide ? " on" : ""}`}><input type="checkbox" checked={pick.hide} onChange={() => toggle("hide")} /><EyeOff size={14} aria-hidden="true" /><span>Ẩn bài<small>Chuyển TOÀN BỘ bài công khai sang Chỉ mình tôi</small></span></label>

          <label className={`tb-run-row${pick.post ? " on" : ""}`}><input type="checkbox" checked={pick.post} onChange={() => toggle("post")} /><Send size={14} aria-hidden="true" /><span>Đăng bài<small>Theo kịch bản, hoặc chọn file riêng cho từng tài khoản</small></span></label>
          {pick.post && <div className="tb-run-params">
            <label className="tb-run-field">Kịch bản
              <select className="input" value={scenarioId ?? ""} onChange={(e) => setScenarioId(Number(e.target.value) || null)}>
                {scenarios === null && <option value="">Đang tải…</option>}
                {scenarios?.length === 0 && <option value="">Chưa có kịch bản</option>}
                {scenarios?.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.perAccount} bài/TK</option>)}
              </select></label>
            <button type="button" className="btn btn-quiet" onClick={() => setEditingScenario(true)}><Pencil size={13} aria-hidden="true" />Sửa / tạo kịch bản</button>
            <label className="tb-run-field">Video đăng
              <select className="input" value={pickFiles ? "pick" : "auto"} onChange={(e) => setPickFiles(e.target.value === "pick")}>
                <option value="auto">Tự chia từ thư mục của kịch bản</option>
                <option value="pick">Chọn file cho từng tài khoản</option>
              </select></label>
            {pickFiles && <>
              <button type="button" className="btn" disabled={!scenarioId || !canPickFiles} onClick={() => setPickingFiles(true)}><FileVideo size={14} aria-hidden="true" />{withFiles.length ? "Sửa file đã chọn" : "Chọn file"}</button>
              {withFiles.length > 0 && <small>Đã chọn {withFiles.reduce((n, id) => n + picks[id].length, 0)} file cho {withFiles.length}/{ids.length} tài khoản{withFiles.length < ids.length ? " — tài khoản chưa có file sẽ không đăng" : ""}. Giờ đăng và caption theo kịch bản.</small>}
            </>}
          </div>}

          <label className={`tb-run-row${pick.feed ? " on" : ""}`}><input type="checkbox" checked={pick.feed} onChange={() => toggle("feed")} /><Clapperboard size={14} aria-hidden="true" /><span>Lướt feed<small>Xem For You như người thật, thỉnh thoảng thả tim</small></span></label>
          {pick.feed && <div className="tb-run-params">
            <label className="tb-run-field">Số phút<input className="input" type="number" min={1} max={60} value={feedMin} onChange={(e) => setFeedMin(Math.min(60, Math.max(1, Number(e.target.value) || 5)))} /></label>
            <label className="tb-run-field">Tỉ lệ thả tim (%)<input className="input" type="number" min={0} max={60} value={likePct} onChange={(e) => setLikePct(Math.min(60, Math.max(0, Number(e.target.value) || 0)))} /></label>
          </div>}

          <label className="tb-run-row off" title="Trang cài đặt TikTok trên web không có mục Bảo mật / Xác minh 2 bước (đã kiểm tra) — chỉ bật được trong ứng dụng điện thoại"><input type="checkbox" disabled /><ShieldCheck size={14} aria-hidden="true" /><span>Bật 2FA<small>TikTok web không có cài đặt 2FA — chỉ bật được trong app điện thoại</small></span></label>

          <label className={`tb-run-row${closeWhenDone ? " on" : ""}`}><input type="checkbox" checked={closeWhenDone} onChange={(e) => setCloseWhenDone(e.target.checked)} /><Square size={13} aria-hidden="true" /><span>Đóng cửa sổ khi xong<small>Xong việc cuối cùng của tài khoản thì tự đóng cửa sổ</small></span></label>

          <div className="tb-run-foot">
            {problem && <small className="tb-run-problem">{problem}</small>}
            <button type="button" className="btn" onClick={() => setOpen(false)}>Hủy</button>
            <button type="button" className="btn btn-primary" disabled={busy || !!problem} onClick={() => void go()}>
              {running ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}Chạy
            </button>
          </div>
        </div>
      )}
      {editingScenario && device && (
        <PostDialog pickOnly count={ids.length} deviceName={device.name} onClose={() => { setEditingScenario(false); void loadScenarios(); }}
          onPost={async (id) => { await loadScenarios(id); }} />
      )}
      {pickingFiles && device && scenarioId && (
        <FilePickDialog accounts={ids.map((id) => ({ id, username: usernames(id) ?? `#${id}` }))} deviceId={device.id} deviceName={device.name}
          scenarioId={scenarioId} perAccount={scenarios?.find((s) => s.id === scenarioId)?.perAccount ?? 1} initial={picks}
          onClose={() => setPickingFiles(false)} onSave={(next) => { setPicks(next); setPickingFiles(false); }} />
      )}
    </div>
  );
}

/** Browser icon next to the username for accounts that have a browser profile on a Windows
 *  machine. Green: its TikTok login is saved in that browser (opening it won't need a login),
 *  whether the window is open or closed. Amber: window open but not signed in yet. Grey: a
 *  profile exists but has no saved login. Hidden if the account never had a browser. */
export function BrowserBadge({ profile }: { profile?: Profile }) {
  if (!profile || profile.status === "revoked") return null;
  const open = OPEN_STATUSES.includes(profile.status);
  const signingIn = open && profile.status !== "logged_in";
  const saved = !signingIn && (profile.status === "logged_in" || !!profile.loggedInAt);
  const tone = signingIn ? " warn" : saved ? " good" : "";
  const since = profile.loggedInAt ? new Date(profile.loggedInAt * 1000).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "";
  const label = signingIn
    ? `Trình duyệt đang mở · ${STATUS_LABEL[profile.status] ?? profile.status}`
    : saved
      ? `Đã lưu đăng nhập trong trình duyệt${open ? " · đang mở" : " — mở lên không cần đăng nhập lại"}${since ? ` (từ ${since})` : ""}`
      : "Có trình duyệt nhưng chưa lưu đăng nhập — lần mở tới sẽ tự đăng nhập";
  return (
    <span className={`tb-browser${tone}`} title={label} aria-label={label} role="img">
      <Globe size={13} aria-hidden="true" />
    </span>
  );
}

const REWARDS_TONE: Record<RewardsStatus, string> = { joined: "good", eligible: "warn", ineligible: "", unavailable: "", restricted: "danger" };
/** Creator Rewards as last read from TikTok Studio; nothing when never checked. */
export function RewardsBadge({ status, detail, checkedAt }: { status: RewardsStatus | null; detail: RewardsDetail | null; checkedAt: number | null }) {
  if (!status || !(status in REWARDS_LABEL)) return null;
  const d = detail ?? {};
  const when = checkedAt ? new Date(checkedAt * 1000).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "";
  const title = [
    `Creator Rewards: ${REWARDS_LABEL[status]}`,
    d.total ? `Đạt ${d.met ?? 0}/${d.total} điều kiện` : "",
    d.button ? `Nút trên TikTok: “${d.button}”` : "",
    d.income30 ? `Thu nhập 30 ngày (mọi chương trình): ${d.income30}` : "",
    d.income7 ? `Thu nhập 7 ngày: ${d.income7}` : "",
    when ? `Kiểm tra lúc ${when}` : "",
  ].filter(Boolean).join("\n");
  return (
    <span className={`tb-status ${REWARDS_TONE[status]}`} title={title} aria-label={title}>
      <BadgeDollarSign size={12} aria-hidden="true" />{rewardsBadgeText(status, d)}
    </span>
  );
}

/** Compact status under the username; renders nothing when the account never used the browser. */
export function BrowserRowStatus({ view }: { view?: AccountBrowserView }) {
  if (!view) return null;
  return (
    <span className={`tb-status ${view.tone}`} title={view.detail} role="status">
      {view.busy ? <Loader2 size={11} className="spin" aria-hidden="true" /> : view.hiding || view.label.startsWith("Đã ẩn") || view.label.startsWith("Ẩn bài") ? <EyeOff size={11} aria-hidden="true" /> : <span className="tb-dot on" aria-hidden="true" />}
      {view.label}
    </span>
  );
}

/** Items for the row context menu. */
export function BrowserMenuItems({ browser, id, onDone }: { browser: TikTokBrowser; id: number; onDone: () => void }) {
  const { device, run, sending, views } = browser;
  const view = views.get(id);
  const disabled = !device || !!sending;
  const hint = !device ? "Chưa chọn máy Windows online" : undefined;
  const item = (kind: Kind, label: string, icon: React.ReactNode, off = false) => (
    <button type="button" role="menuitem" className="menu-item tb-menu-item" disabled={disabled || off} title={hint}
      onClick={() => { onDone(); void run(kind, [id]); }}>
      {icon}{label}
    </button>
  );
  return (
    <div className="tb-menu" role="group" aria-label="Trình duyệt TikTok">
      <div className="tb-menu-head">Trình duyệt TikTok{device ? ` · ${device.name}` : ""}</div>
      {item("open", view?.hasWindow ? "Trình duyệt đang mở" : "Mở trình duyệt", <Play size={14} aria-hidden="true" />, !!view?.hasWindow)}
      {item("rewards", "Kiểm tra Creator Rewards", <BadgeDollarSign size={14} aria-hidden="true" />)}
      {item("hide", view?.hiding ? "Đang ẩn bài…" : "Ẩn bài (Chỉ mình tôi)", <EyeOff size={14} aria-hidden="true" />, !!view?.hiding)}
      <button type="button" role="menuitem" className="menu-item tb-menu-item" disabled={disabled || !!view?.feeding} title={hint}
        onClick={() => { onDone(); void run("feed", [id], { durationMs: 5 * 60000 }); }}>
        <Clapperboard size={14} aria-hidden="true" />{view?.feeding ? "Đang lướt feed…" : "Lướt feed (5 phút)"}
      </button>
      {item("close", "Đóng trình duyệt", <Square size={13} aria-hidden="true" />, !view?.hasWindow && !view?.hiding && !view?.feeding)}
    </div>
  );
}
