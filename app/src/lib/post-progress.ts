// A running post's progress as the agent reports it (browser_jobs.result), and how the web shows
// it: "Đăng video 2/3 · Đang tải lên 35%". Shared by the accounts table and the /browser windows tab.

export interface PostProgress { posted: number; total: number; video?: number; step?: string; upload?: number; error?: string }

export const POST_STEP_TEXT: Record<string, string> = {
  window: "Đang mở trình duyệt", login: "Đang đăng nhập", open: "Mở trang đăng", queue: "Chờ lượt tải lên (cùng proxy)", file: "Chọn video",
  caption: "Điền caption", schedule: "Đặt lịch", upload: "Đang tải lên", submit: "Bấm Đăng", confirm: "Chờ TikTok xác nhận",
};

export function parsePostProgress(result: string | null | undefined): PostProgress | null {
  if (!result) return null;
  try {
    const r = JSON.parse(result) as PostProgress;
    return typeof r === "object" && r && typeof r.total === "number" ? r : null;
  } catch { return null; }
}

/** One line for a post job: live progress while running, else where it stands. */
export function postProgressText(state: string, p: PostProgress | null, waitingBehind = 0): string {
  if (state === "queued" || state === "claimed") return waitingBehind ? "Chờ đến lượt (đang đăng bài trước)" : "Chờ máy nhận lệnh đăng";
  if (state === "running") {
    if (!p?.step) return "Đang đăng bài";
    const step = POST_STEP_TEXT[p.step] ?? p.step;
    const upload = p.step === "upload" && typeof p.upload === "number" ? ` ${p.upload}%` : "";
    const head = p.total > 1 || p.video ? `Đăng video ${Math.max(1, p.video ?? 1)}/${p.total}` : "Đăng video";
    return `${head} · ${step}${upload}`;
  }
  if (state === "done" && p) return `Đã đăng ${p.posted}/${p.total} bài`;
  return "";
}
