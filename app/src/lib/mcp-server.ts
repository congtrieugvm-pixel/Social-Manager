// MCP server for the website (Streamable HTTP, stateless JSON responses): lets Claude read the
// user's TikTok accounts / machines / browser status and run the browser features, as that user.
// Every tool goes through the same service functions as the website buttons (owner-scoped, same
// limits and checks), so Claude can do exactly what the user can do on the web — no more.

import { parseRewardsDetail, REWARDS_STATUSES } from "./rewards";
import { and, asc, desc, eq, inArray, like, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, groups, statuses, browserProfiles as profiles, browserProxies as proxies, browserJobs as jobs } from "@/lib/db/schema";
import { AuthError } from "@/lib/auth";
import * as service from "@/lib/browser-service";
import { AGENT_RELEASE, agentOutdated } from "@/lib/agent-release";
import { insightPageAssignments, insightPageGroups, insightTokens } from "@/lib/db/schema";
import { loadSnapshots } from "@/lib/insight-snapshots";
import { loadCandidates } from "@/lib/insight-tokens";
import { groupLabel } from "@/lib/page-groups";
import { MAX_LABELS, callsPerPage, checkPost, pageVideoStatus, publishToPage, setAiLabel } from "@/lib/page-publish";
import { EarningsInputError, MAX_EARNING_DAYS, earningsRange, fetchPageEarnings } from "@/lib/page-earnings";
import { callWebApi, listWebApi } from "@/lib/mcp-api";
import { createUploadLink, imageUrlsFor, listImages } from "@/lib/media-store";
import { MAX_VIDEO_GB, createVideoUploadLink, deleteVideo, listVideos, videoUrlFor } from "@/lib/video-store";
import { composePostImage } from "@/lib/post-image";
import { fetchScheduledBatch } from "@/lib/page-posts";
import { MAX_DELETES, deletePagePosts } from "@/lib/page-post-delete";

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "social-manager", title: "Social Manager", version: "1.0.0" };
const INSTRUCTIONS = [
  "Social Manager quản lý tài khoản TikTok, Facebook, Facebook Page (Insight), kênh YouTube (Bookmark Key) và điều khiển trình duyệt trên máy Windows của người dùng.",
  "Mọi thao tác chạy trên máy Windows đã kết nối (xem list_machines); lệnh được xếp hàng, máy nhận trong ~3–15 giây.",
  "Quy trình thường dùng: list_accounts (lấy account_id) → open_browser / post_videos / hide_posts / browse_feed / rename_accounts / check_creator_rewards → get_browser_status để theo dõi từng bước.",
  "Ẩn bài và đổi username thay đổi tài khoản thật (đổi username bị khóa 30 ngày): hỏi lại người dùng trước khi gọi.",
  "Facebook Page: list_facebook_pages (Trang + token quản lý) → publish_to_pages. Người dùng đã bảo đăng thì đăng luôn, KHÔNG hỏi xác nhận lại; chỉ hỏi khi thiếu nội dung/ảnh hoặc không rõ đăng Trang nào. Đăng xong báo kết quả từng Trang; Trang lỗi không rõ ràng thì không tự đăng lại.",
  "Ảnh để đăng: TỰ gửi, không nhờ người dùng tải lại và không hỏi xin phép tải ảnh. Có công cụ chạy lệnh (Cowork, Claude Code, chạy mã trong chat) thì gọi create_image_upload_link một lần rồi chạy lệnh trong send_command cho từng file ảnh; kết quả trả image.id → publish_to_pages với image_ids (đúng thứ tự người dùng muốn). Chỉ khi không có công cụ chạy lệnh, không có file, hoặc mạng bị chặn mới đưa upload_page cho người dùng.",
  "Video để đăng lên Facebook Page: TỰ tải lên, không bắt người dùng tải tay và không hỏi xin phép. Gọi create_video_upload_link một lần rồi chạy send_command cho từng file video; kết quả cuối trả video.id → publish_to_pages với video_ids (mỗi bài 1 video; nhiều video thì gọi nhiều lần). Video đã tải trong 48 giờ: list_uploaded_videos, không tải lại. Đã đăng / hẹn giờ xong ở mọi Trang cần đăng: gọi delete_uploaded_video kèm posts để trả chỗ trong kho; báo Facebook chưa lấy xong thì đợi vài phút rồi gọi lại, không bỏ posts.",
  "Bài có video/ảnh làm bằng AI: publish_to_pages với ai_label: true để gắn nhãn AI của Facebook. Bài vẫn được đăng kể cả khi chưa gắn được nhãn: xem aiLabel trong kết quả từng Trang; pending = true thì đợi vài phút rồi gọi set_ai_label (KHÔNG đăng lại bài).",
  "Bài đang hẹn giờ trên Trang: list_scheduled_posts. Xoá bài (đang hẹn hoặc đã đăng): delete_page_posts — không khôi phục được, luôn nêu rõ bài nào và chờ người dùng đồng ý.",
  "Thu nhập kiếm tiền nội dung của Trang (số tiền, theo ngày, theo nguồn): get_page_earnings. Chỉ đọc. Nói rõ đây là số ước tính của Meta; tổng 0 không chứng minh Trang đã bật hay chưa bật kiếm tiền; không tự quy đổi approximate ra tiền.",
  "Cần ảnh đăng bài ghép chữ từ ảnh Wikimedia/Flickr: compose_post_image (máy chủ tự tải ảnh, ghép chữ, lưu 48 giờ) → dùng id trả về cho publish_to_pages (image_ids).",
  "Mọi tính năng khác của website (sửa/xóa/nhập/xuất tài khoản TikTok, nhóm, trạng thái, proxy, tài khoản Facebook, token & nhóm Trang, tự bình luận, kênh YouTube, NexLev, quản trị người dùng): list_web_api để xem API → call_web_api để gọi, kết quả giống hệt thao tác trên web.",
  "Trước khi xóa, sửa hàng loạt, chuyển tài khoản, bình luận công khai: nói rõ sẽ làm gì và chờ người dùng đồng ý (đăng bài lên Trang theo yêu cầu thì không cần).",
  "Trả lời người dùng bằng tiếng Việt.",
].join("\n");

const now = () => Math.floor(Date.now() / 1000);
type Args = Record<string, unknown>;
interface Tool {
  name: string; title: string; description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run: (owner: number, args: Args, origin: string) => Promise<unknown>;
}

/** Which of the user's saved tokens manage each page: from the page lists the website last read. */
async function tokensForPages(owner: number, pageIds: string[]) {
  const snaps = await loadSnapshots(owner, "pages");
  const managing = new Map<string, number[]>();
  for (const [key, snap] of Object.entries(snaps)) {
    const tokenId = Number(key.replace(/^t:/, ""));
    for (const p of (Array.isArray(snap.data) ? snap.data : []) as Array<{ id: string }>) managing.set(p.id, [...(managing.get(p.id) ?? []), tokenId]);
  }
  const candidates = await loadCandidates(owner, [...new Set(pageIds.flatMap((id) => managing.get(id) ?? []))]);
  const byId = new Map(candidates.map((c) => [c.tokenId, c]));
  return (pageId: string) => (managing.get(pageId) ?? []).map((t) => byId.get(t)).filter((c): c is NonNullable<typeof c> => !!c);
}

// ── argument helpers ────────────────────────────────────────────────────────────────────────
const bad = (msg: string): never => { throw new AuthError(msg, 400); };
const intArg = (v: unknown, name: string, min = 1, max = Number.MAX_SAFE_INTEGER) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) bad(`${name} phải là số nguyên ${min}–${max}`);
  return n;
};
const idList = (v: unknown, name = "account_ids", max = 200): number[] => {
  if (!Array.isArray(v) || !v.length) bad(`${name}: cần danh sách id (lấy từ list_accounts)`);
  const ids = [...new Set((v as unknown[]).map((x) => intArg(x, name)))];
  if (ids.length > max) bad(`${name}: tối đa ${max} id mỗi lần`);
  return ids;
};
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const ACCOUNT_IDS = { type: "array", items: { type: "integer" }, minItems: 1, maxItems: 200, description: "id tài khoản TikTok (từ list_accounts)" };
const DEVICE_ID = { type: "string", description: "Máy Windows chạy lệnh (từ list_machines). Bỏ trống = máy đang online." };
const CLOSE_WHEN_DONE = { type: "boolean", description: "Xong việc cuối cùng của tài khoản thì tự đóng cửa sổ" };

/** The machine to run on: the one asked for, else the online one (the most recently seen). */
async function pickDevice(owner: number, wanted: unknown): Promise<string> {
  const st = await service.browserState(owner);
  const online = st.devices.filter((d) => d.lastSeenAt >= st.now - 60).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  if (typeof wanted === "string" && wanted) {
    if (!st.devices.some((d) => d.id === wanted)) bad("Không tìm thấy máy Windows này (xem list_machines)");
    return wanted;
  }
  if (!online.length) bad(`Chưa có máy Windows online. Cài chương trình: ${AGENT_RELEASE.url} (giải nén, mở Setup.vbs, đăng nhập).`);
  return online[0].id;
}

/** Queue one kind of job for many accounts (the website takes 20 per request). */
async function queueAll(owner: number, kind: string, ids: number[], extra: Args) {
  const results: Array<{ account_id: number; ok: boolean; error?: string }> = [];
  for (let i = 0; i < ids.length; i += 20) {
    const r = await service.queue(owner, { kind, ids: ids.slice(i, i + 20), autofill: true, ...extra });
    for (const x of r.results) results.push({ account_id: x.id, ok: x.ok, ...(x.error ? { error: x.error } : {}) });
  }
  return { queued: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok), note: "Đã xếp hàng. Dùng get_browser_status để theo dõi từng bước." };
}

const parse = (s: string | null | undefined) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

// ── tools ───────────────────────────────────────────────────────────────────────────────────
export const TOOLS: Tool[] = [
  {
    name: "list_accounts", title: "Danh sách tài khoản TikTok",
    description: "Liệt kê tài khoản TikTok của người dùng: id, username, nhóm, trạng thái, follower/video, trình duyệt (đã lưu đăng nhập / đang mở), Creator Rewards lần kiểm tra gần nhất. Lọc theo tên, nhóm hoặc trạng thái Creator Rewards.",
    inputSchema: obj({ search: { type: "string", description: "Một phần username" }, group_id: { type: "integer", description: "Chỉ nhóm này (từ list_groups); 0 = không nhóm" }, creator_rewards: { type: "string", enum: [...REWARDS_STATUSES, "unchecked"], description: "joined = đang tham gia, eligible = có nút Join, ineligible = chưa đủ điều kiện, unavailable = không có chương trình, restricted = bị hạn chế, unchecked = chưa kiểm tra" }, limit: { type: "integer", minimum: 1, maximum: 200, default: 50 }, offset: { type: "integer", minimum: 0, default: 0 } }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (owner, a) => {
      const limit = a.limit == null ? 50 : intArg(a.limit, "limit", 1, 200), offset = a.offset == null ? 0 : intArg(a.offset, "offset", 0);
      const where = [eq(accounts.ownerUserId, owner)];
      if (typeof a.search === "string" && a.search.trim()) where.push(like(accounts.username, `%${a.search.trim().slice(0, 80)}%`));
      if (a.group_id != null) where.push(Number(a.group_id) === 0 ? sql`${accounts.groupId} IS NULL` : eq(accounts.groupId, intArg(a.group_id, "group_id")));
      if (a.creator_rewards != null) {
        if (a.creator_rewards === "unchecked") where.push(sql`${accounts.rewardsStatus} IS NULL`);
        else if ((REWARDS_STATUSES as readonly unknown[]).includes(a.creator_rewards)) where.push(eq(accounts.rewardsStatus, String(a.creator_rewards)));
        else bad("creator_rewards không hợp lệ");
      }
      const rows = await db.select({
        rewardsStatus: accounts.rewardsStatus, rewardsDetail: accounts.rewardsDetail, rewardsCheckedAt: accounts.rewardsCheckedAt,
        id: accounts.id, username: accounts.username, group: groups.name, status: statuses.name,
        followers: accounts.followerCount, videos: accounts.videoCount, browser: profiles.status, savedLoginAt: profiles.loggedInAt,
      }).from(accounts)
        .leftJoin(groups, eq(groups.id, accounts.groupId)).leftJoin(statuses, eq(statuses.id, accounts.statusId))
        .leftJoin(profiles, eq(profiles.accountId, accounts.id))
        .where(and(...where)).orderBy(asc(accounts.username)).limit(limit).offset(offset);
      const [{ total }] = await db.select({ total: sql<number>`count(*)` }).from(accounts).where(and(...where));
      return { total: Number(total), offset, accounts: rows.map(({ rewardsStatus, rewardsDetail, rewardsCheckedAt, ...r }) => ({ ...r, creatorRewards: rewardsStatus ? { status: rewardsStatus, ...parseRewardsDetail(rewardsDetail), checkedAt: new Date((rewardsCheckedAt ?? 0) * 1000).toISOString() } : null, browser: r.browser ?? "chưa có trình duyệt", savedLogin: !!r.savedLoginAt, savedLoginAt: undefined })) };
    },
  },
  {
    name: "list_groups", title: "Danh sách nhóm",
    description: "Các nhóm tài khoản TikTok (id, tên, số tài khoản).",
    inputSchema: obj({}), annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (owner) => ({
      groups: await db.select({ id: groups.id, name: groups.name, accounts: sql<number>`(SELECT count(*) FROM accounts a WHERE a.group_id = ${groups.id} AND a.owner_user_id = ${owner})` })
        .from(groups).where(eq(groups.ownerUserId, owner)).orderBy(asc(groups.name)),
    }),
  },
  {
    name: "list_machines", title: "Máy Windows",
    description: "Các máy Windows đã kết nối: id, tên, phiên bản chương trình, online hay không, số cửa sổ tối đa, có bản mới không.",
    inputSchema: obj({}), annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (owner) => {
      const st = await service.browserState(owner);
      return {
        latestVersion: AGENT_RELEASE.version, download: AGENT_RELEASE.url,
        machines: st.devices.map((d) => ({ id: d.id, name: d.name, version: d.version, online: d.lastSeenAt >= st.now - 60, lastSeen: new Date(d.lastSeenAt * 1000).toISOString(), maxWindows: d.maxWindows, outdated: agentOutdated(d.version) })),
      };
    },
  },
  {
    name: "get_browser_status", title: "Trạng thái trình duyệt",
    description: "Trạng thái trình duyệt của tài khoản: cửa sổ (đang mở / đã đăng nhập), việc đang chạy và bước hiện tại (đăng nhập, chờ mã email, tải video 35%…), việc đang chờ, kết quả gần nhất (đã đăng 3/3, lỗi gì).",
    inputSchema: obj({ account_ids: { ...ACCOUNT_IDS, description: "Bỏ trống = các tài khoản có hoạt động trong 24 giờ" } }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (owner, a) => {
      const st = await service.browserState(owner);
      const wanted = a.account_ids == null ? null : new Set(idList(a.account_ids));
      const ids = new Set<number>([...st.profiles.map((p) => p.accountId), ...st.jobs.map((j) => j.accountId).filter((v): v is number => v != null)]);
      const out = [];
      for (const id of ids) {
        if (wanted && !wanted.has(id)) continue;
        const p = st.profiles.find((x) => x.accountId === id);
        const mine = st.jobs.filter((j) => j.accountId === id); // newest first
        const running = mine.filter((j) => j.state === "running").map((j) => ({ job_id: j.id, kind: j.kind, step: parse(j.step), progress: parse(j.result) }));
        const waiting = mine.filter((j) => j.state === "queued" || j.state === "claimed").map((j) => ({ job_id: j.id, kind: j.kind }));
        const last = mine.find((j) => ["done", "error"].includes(j.state) && j.kind !== "close");
        out.push({
          account_id: id, username: p?.username ?? mine[0]?.username ?? null,
          window: p ? p.status : "chưa có", savedLogin: !!p?.loggedInAt,
          running, waiting,
          last: last ? { kind: last.kind, state: last.state, error: last.error, result: parse(last.result), at: new Date(last.createdAt * 1000).toISOString() } : null,
        });
      }
      if (wanted) for (const id of wanted) if (!ids.has(id)) out.push({ account_id: id, window: "chưa có", running: [], waiting: [], last: null });
      return { accounts: out };
    },
  },
  {
    name: "list_post_scenarios", title: "Kịch bản đăng bài",
    description: "Các kịch bản đăng đã lưu (thư mục video chung, caption, số bài mỗi tài khoản, giờ đăng). Dùng id cho post_videos.",
    inputSchema: obj({}), annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (owner) => service.listScenarios(owner),
  },
  {
    name: "list_proxies", title: "Proxy",
    description: "Các proxy đã lưu: id, tên, nhóm proxy, máy chủ, bật/tắt. Dùng nhóm proxy cho distribute_proxies.",
    inputSchema: obj({}), annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (owner) => ({
      proxies: await db.select({ id: proxies.id, name: proxies.name, group: proxies.groupName, server: proxies.server, enabled: proxies.enabled })
        .from(proxies).where(eq(proxies.ownerUserId, owner)).orderBy(asc(proxies.groupName), asc(proxies.name)),
    }),
  },
  {
    name: "list_jobs", title: "Lịch sử lệnh",
    description: "Các lệnh trình duyệt gần đây (mới nhất trước): loại, tài khoản, trạng thái, lỗi, kết quả. Lọc chỉ lệnh đang chờ/đang chạy.",
    inputSchema: obj({ active_only: { type: "boolean", default: false }, limit: { type: "integer", minimum: 1, maximum: 100, default: 30 } }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (owner, a) => {
      const where = [eq(jobs.ownerUserId, owner), ne(jobs.kind, "list_files")];
      if (a.active_only === true) where.push(inArray(jobs.state, ["queued", "claimed", "running"]));
      const rows = await db.select({ id: jobs.id, kind: jobs.kind, state: jobs.state, error: jobs.error, result: jobs.result, step: jobs.step, createdAt: jobs.createdAt, accountId: jobs.accountId, username: accounts.username })
        .from(jobs).leftJoin(accounts, eq(accounts.id, jobs.accountId)).where(and(...where)).orderBy(desc(jobs.createdAt))
        .limit(a.limit == null ? 30 : intArg(a.limit, "limit", 1, 100));
      return { jobs: rows.map((j) => ({ job_id: j.id, kind: j.kind, account_id: j.accountId, username: j.username, state: j.state, error: j.error, result: parse(j.result), step: parse(j.step), at: new Date(j.createdAt * 1000).toISOString() })) };
    },
  },
  {
    name: "open_browser", title: "Mở trình duyệt",
    description: "Mở trình duyệt TikTok của các tài khoản trên máy Windows (dùng đăng nhập đã lưu, hoặc tự đăng nhập — lấy mã email tự động). Cửa sổ giữ mở.",
    inputSchema: obj({ account_ids: ACCOUNT_IDS, device_id: DEVICE_ID }, ["account_ids"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    run: async (owner, a) => queueAll(owner, "open", idList(a.account_ids), { deviceId: await pickDevice(owner, a.device_id), order: 0 }),
  },
  {
    name: "close_browser", title: "Đóng trình duyệt",
    description: "Đóng cửa sổ trình duyệt của các tài khoản (dừng việc đang chạy trong đó).",
    inputSchema: obj({ account_ids: ACCOUNT_IDS, device_id: DEVICE_ID }, ["account_ids"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    run: async (owner, a) => queueAll(owner, "close", idList(a.account_ids), { deviceId: await pickDevice(owner, a.device_id) }),
  },
  {
    name: "post_videos", title: "Đăng bài theo kịch bản",
    description: "Đăng video lên TikTok cho các tài khoản theo một kịch bản đã lưu (list_post_scenarios): video chia từ thư mục chung, mỗi video đăng 1 lần; đăng ngay hoặc hẹn giờ theo kịch bản.",
    inputSchema: obj({ account_ids: ACCOUNT_IDS, scenario_id: { type: "integer", description: "id kịch bản (list_post_scenarios)" }, close_when_done: CLOSE_WHEN_DONE, device_id: DEVICE_ID }, ["account_ids", "scenario_id"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    run: async (owner, a) => {
      // The scenario's times are Vietnam time: "today" starts at Vietnam midnight.
      const dayEpoch = Math.floor((now() + 7 * 3600) / 86400) * 86400 - 7 * 3600;
      return queueAll(owner, "post", idList(a.account_ids), { deviceId: await pickDevice(owner, a.device_id), scenarioId: intArg(a.scenario_id, "scenario_id"), dayEpoch, closeWhenDone: a.close_when_done === true, order: 4 });
    },
  },
  {
    name: "hide_posts", title: "Ẩn bài (Chỉ mình tôi)",
    description: "Chuyển TOÀN BỘ bài công khai của các tài khoản sang Chỉ mình tôi trong TikTok Studio. Thay đổi tài khoản thật — hỏi người dùng trước.",
    inputSchema: obj({ account_ids: ACCOUNT_IDS, close_when_done: CLOSE_WHEN_DONE, device_id: DEVICE_ID }, ["account_ids"]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    run: async (owner, a) => queueAll(owner, "hide", idList(a.account_ids), { deviceId: await pickDevice(owner, a.device_id), closeWhenDone: a.close_when_done === true, order: 3 }),
  },
  {
    name: "browse_feed", title: "Lướt feed",
    description: "Lướt For You như người thật (xem video, thỉnh thoảng thả tim) trong một số phút.",
    inputSchema: obj({ account_ids: ACCOUNT_IDS, minutes: { type: "integer", minimum: 1, maximum: 60, default: 5 }, like_percent: { type: "integer", minimum: 0, maximum: 60, default: 15 }, close_when_done: CLOSE_WHEN_DONE, device_id: DEVICE_ID }, ["account_ids"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    run: async (owner, a) => queueAll(owner, "feed", idList(a.account_ids), {
      deviceId: await pickDevice(owner, a.device_id), order: 5, closeWhenDone: a.close_when_done === true,
      durationMs: (a.minutes == null ? 5 : intArg(a.minutes, "minutes", 1, 60)) * 60000, likeRate: (a.like_percent == null ? 15 : intArg(a.like_percent, "like_percent", 0, 60)) / 100,
    }),
  },
  {
    name: "check_creator_rewards", title: "Kiểm tra Creator Rewards",
    description: "Đăng nhập từng tài khoản trên máy Windows, mở TikTok Studio › Kiếm tiền và đọc trạng thái Creator Rewards: đang tham gia, có nút Join, chưa đủ điều kiện (đạt mấy/mấy điều kiện), không có chương trình, bị hạn chế. Chỉ đọc, không bấm Join. Kết quả lưu vào tài khoản — xem lại bằng list_accounts (creatorRewards) khi get_browser_status báo xong.",
    inputSchema: obj({ account_ids: ACCOUNT_IDS, close_when_done: CLOSE_WHEN_DONE, device_id: DEVICE_ID }, ["account_ids"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    run: async (owner, a) => queueAll(owner, "rewards", idList(a.account_ids), { deviceId: await pickDevice(owner, a.device_id), closeWhenDone: a.close_when_done === true, order: 2 }),
  },
  {
    name: "rename_accounts", title: "Đổi username",
    description: "Đổi username TikTok (2–24 ký tự: chữ, số, _ và .). Tên đã có người dùng thì tự thêm số. TikTok chỉ cho đổi 30 ngày một lần — hỏi người dùng trước.",
    inputSchema: obj({ renames: { type: "array", minItems: 1, maxItems: 200, items: obj({ account_id: { type: "integer" }, username: { type: "string" } }, ["account_id", "username"]) }, close_when_done: CLOSE_WHEN_DONE, device_id: DEVICE_ID }, ["renames"]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    run: async (owner, a) => {
      if (!Array.isArray(a.renames) || !a.renames.length) bad("renames: cần danh sách {account_id, username}");
      const renameTo: Record<string, string> = {};
      for (const r of a.renames as Args[]) renameTo[String(intArg(r?.account_id, "account_id"))] = String(r?.username ?? "").trim().replace(/^@/, "");
      return queueAll(owner, "rename", Object.keys(renameTo).map(Number), { deviceId: await pickDevice(owner, a.device_id), renameTo, closeWhenDone: a.close_when_done === true, order: 1 });
    },
  },
  {
    name: "distribute_proxies", title: "Chia đều nhóm proxy",
    description: "Gán cho mỗi tài khoản một proxy riêng trong một nhóm proxy, chia đều (proxy ít tài khoản nhất được chia trước). Áp dụng từ lần mở trình duyệt tới.",
    inputSchema: obj({ proxy_group: { type: "string", description: "Tên nhóm proxy (list_proxies)" }, account_ids: ACCOUNT_IDS }, ["proxy_group", "account_ids"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async (owner, a) => service.distributeProxies(owner, { groupName: a.proxy_group, ids: idList(a.account_ids, "account_ids", 500) }),
  },
  {
    name: "register_accounts", title: "Đăng ký tài khoản TikTok",
    description: "Tạo tài khoản từ danh sách hộp thư (mỗi dòng: email|mật khẩu|refresh_token|client_id hoặc email|mật khẩu, tối đa 20) và mở trình duyệt đăng ký trên máy Windows. Chương trình tự điền và lấy mã email; NGƯỜI DÙNG phải tự giải captcha trong cửa sổ.",
    inputSchema: obj({ mailboxes: { type: "string", description: "Các dòng hộp thư, cách nhau bởi xuống dòng" }, group_id: { type: "integer" }, proxy_group: { type: "string" }, device_id: DEVICE_ID }, ["mailboxes"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    run: async (owner, a) => service.createRegistrations(owner, { lines: a.mailboxes, groupId: a.group_id ?? null, proxyGroup: a.proxy_group ?? null, deviceId: await pickDevice(owner, a.device_id) }),
  },
  {
    name: "list_facebook_pages", title: "Facebook Page",
    description: "Các Facebook Page người dùng quản lý qua token đã lưu (trang Insight): id, tên, nhóm Trang, token quản lý. Danh sách theo lần đọc gần nhất trên web.",
    inputSchema: obj({ search: { type: "string", description: "Một phần tên Trang" }, group: { type: "string", description: "Tên nhóm Trang; nhóm mẹ gồm cả Trang của nhóm con" } }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (owner, a) => {
      const [snaps, tokens, groupRows, assigned] = await Promise.all([
        loadSnapshots(owner, "pages"),
        db.select({ id: insightTokens.id, label: insightTokens.label, fbName: insightTokens.fbName }).from(insightTokens).where(eq(insightTokens.ownerUserId, owner)),
        db.select({ id: insightPageGroups.id, name: insightPageGroups.name, parentId: insightPageGroups.parentId }).from(insightPageGroups).where(eq(insightPageGroups.ownerUserId, owner)),
        db.select({ pageId: insightPageAssignments.pageId, groupId: insightPageAssignments.groupId }).from(insightPageAssignments).where(eq(insightPageAssignments.ownerUserId, owner)),
      ]);
      const tokenName = new Map(tokens.map((t) => [t.id, t.label?.trim() || t.fbName?.trim() || `Token #${t.id}`]));
      const groupRow = new Map(groupRows.map((g) => [g.id, g]));
      const groupName = new Map(groupRows.map((g) => [g.id, groupLabel(g, groupRow)]));
      const groupOf = new Map(assigned.map((x) => [x.pageId, groupName.get(x.groupId) ?? null]));
      const pages = new Map<string, { id: string; name: string; group: string | null; tokens: string[] }>();
      for (const [key, snap] of Object.entries(snaps)) {
        const tokenId = Number(key.replace(/^t:/, ""));
        if (!tokenName.has(tokenId)) continue; // a deleted token
        for (const p of (Array.isArray(snap.data) ? snap.data : []) as Array<{ id: string; name: string }>) {
          const cur = pages.get(p.id) ?? { id: p.id, name: p.name, group: groupOf.get(p.id) ?? null, tokens: [] };
          cur.tokens.push(tokenName.get(tokenId)!);
          pages.set(p.id, cur);
        }
      }
      const term = typeof a.search === "string" ? a.search.trim().toLowerCase() : "";
      const wantGroup = typeof a.group === "string" ? a.group.trim().toLowerCase() : "";
      // "Mẹ / Con", just "Con", or "Mẹ" (which includes its children).
      const inWantedGroup = (g: string) => g === wantGroup || g.startsWith(`${wantGroup} / `) || g.endsWith(` / ${wantGroup}`);
      const list = [...pages.values()].filter((p) => (!term || p.name.toLowerCase().includes(term)) && (!wantGroup || inWantedGroup((p.group ?? "").toLowerCase())));
      return { total: list.length, pages: list.sort((x, y) => x.name.localeCompare(y.name, "vi")) };
    },
  },
  {
    name: "get_page_earnings", title: "Thu nhập kiếm tiền của Trang",
    description: "Thu nhập từ kiếm tiền nội dung của Facebook Page: tổng, loại tiền, từng ngày và theo nguồn (reels, ảnh…, khi Facebook có trả). Chỉ đọc. Ngày tính theo giờ Thái Bình Dương như Meta; amount null = Facebook chưa có số ngày đó. Mặc định 28 ngày gần nhất tính cả hôm nay.",
    inputSchema: obj({
      page_ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10, description: "id Trang (list_facebook_pages); tối đa 10 mỗi lần" },
      days: { type: "integer", minimum: 1, maximum: MAX_EARNING_DAYS, description: `Số ngày gần nhất, tính cả hôm nay (1–${MAX_EARNING_DAYS}). Không dùng cùng from/to` },
      from: { type: "string", description: "Ngày đầu YYYY-MM-DD" },
      to: { type: "string", description: "Ngày cuối YYYY-MM-DD, tính cả ngày này. Bỏ trống = hôm nay" },
    }, ["page_ids"]),
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: async (owner, a) => {
      const pageIds = [...new Set((Array.isArray(a.page_ids) ? a.page_ids : []).map(String))];
      if (!pageIds.length || !pageIds.every((x) => /^\d+$/.test(x))) bad("page_ids: cần id Trang (list_facebook_pages)");
      if (pageIds.length > 10) bad("page_ids: tối đa 10 Trang mỗi lần");
      let range;
      try { range = earningsRange(a); } catch (e) { if (e instanceof EarningsInputError) return bad(e.message); throw e; }
      const tokensOf = await tokensForPages(owner, pageIds);
      const results: Record<string, unknown> = {};
      for (const id of pageIds) results[id] = await fetchPageEarnings(id, tokensOf(id), range);
      return { ...range, timezone: "America/Los_Angeles", results };
    },
  },
  {
    name: "publish_to_pages", title: "Đăng bài lên Facebook Page",
    description: "Đăng (hoặc hẹn giờ) một bài lên nhiều Facebook Page: nội dung, link, ảnh (ảnh đã tải lên qua image_ids và/hoặc link công khai, tối đa 10) hoặc 1 video (đã tải lên qua video_ids, hoặc link công khai video_url). Mỗi Trang đăng 1 lần bằng token quản lý nó. Người dùng yêu cầu đăng thì đăng luôn, không hỏi xác nhận lại.",
    inputSchema: obj({
      page_ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10, description: "id Trang (list_facebook_pages); tối đa 10 mỗi lần (ít hơn khi nhiều ảnh)" },
      message: { type: "string" }, link: { type: "string" },
      image_ids: { type: "array", items: { type: "string" }, maxItems: 10, description: "Ảnh người dùng đã tải lên (id từ list_uploaded_images) — đứng trước image_urls" },
      image_urls: { type: "array", items: { type: "string" }, maxItems: 10, description: "Link ảnh công khai" }, video_url: { type: "string", description: "Link video công khai (khi không dùng video_ids)" },
      video_ids: { type: "array", items: { type: "string" }, maxItems: 1, description: "Video đã tải lên (id từ create_video_upload_link / list_uploaded_videos). Mỗi bài 1 video; không dùng cùng video_url hoặc ảnh" },
      scheduled_at: { type: "string", description: "Giờ hẹn ISO 8601 (vd 2026-12-20T20:00:00+07:00), 10 phút – 30 ngày tới. Bỏ trống = đăng ngay." },
      ai_label: { type: "boolean", description: "true = gắn nhãn AI của Facebook (tự khai nội dung làm bằng AI), cho bài video, ảnh, chữ; đăng ngay hoặc hẹn giờ. Kết quả từng Trang có aiLabel: ok, hoặc pending/error — khi đó dùng set_ai_label, không đăng lại. Ảnh JPG/PNG qua image_ids còn được gắn dấu AI chuẩn trong file để Facebook nhận ra; ảnh từ image_urls bên ngoài thì không, nên ảnh AI hãy tải lên trước" },
    }, ["page_ids"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    run: async (owner, a, origin) => {
      const uploaded = await imageUrlsFor(owner, (Array.isArray(a.image_ids) ? a.image_ids : []).map(String), origin);
      const videoIds = (Array.isArray(a.video_ids) ? a.video_ids : []).map(String);
      if (videoIds.length > 1) bad("video_ids: mỗi bài chỉ 1 video — gọi publish_to_pages riêng cho từng video");
      if (videoIds.length && a.video_url) bad("Chỉ dùng video_ids hoặc video_url, không cả hai");
      const videoUrl = videoIds.length ? await videoUrlFor(owner, videoIds[0], origin) : a.video_url;
      let post;
      try {
        post = checkPost({ message: a.message, link: a.link, imageUrls: [...uploaded, ...(Array.isArray(a.image_urls) ? a.image_urls : [])], videoUrl,
          scheduledAt: typeof a.scheduled_at === "string" && a.scheduled_at ? Math.floor(Date.parse(a.scheduled_at) / 1000) : null, aiLabel: a.ai_label });
      } catch (e) { return bad(e instanceof Error ? e.message : "Bài đăng không hợp lệ"); }
      const pageIds = (Array.isArray(a.page_ids) ? a.page_ids : []).map(String).filter((x) => /^\d+$/.test(x));
      const maxPages = Math.max(1, Math.min(10, Math.floor(40 / callsPerPage(post))));
      if (!pageIds.length) bad("page_ids: cần id Trang (list_facebook_pages)");
      if (pageIds.length > maxPages) bad(`Tối đa ${maxPages} Trang mỗi lần với bài này — gọi nhiều lần`);
      const tokensOf = await tokensForPages(owner, pageIds);
      const results: Record<string, unknown> = {};
      for (const pageId of pageIds) {
        const mine = tokensOf(pageId);
        results[pageId] = mine.length ? await publishToPage(pageId, mine, post) : { ok: false, error: "Không có token nào của bạn quản lý Trang này (mở Insight để đọc lại danh sách Trang)" };
      }
      return { scheduledAt: post.scheduledAt ? new Date(post.scheduledAt * 1000).toISOString() : null, results };
    },
  },
  {
    name: "set_ai_label", title: "Gắn nhãn AI cho bài trên Trang",
    description: "Gắn (hoặc bỏ) nhãn AI của Facebook cho bài ĐÃ đăng hoặc ĐÃ hẹn giờ trên Trang; không đổi nội dung, giờ hẹn hay đăng lại bài. Dùng khi publish_to_pages trả aiLabel chưa ok, hoặc cho bài cũ người dùng muốn gắn. pending = true: Facebook chưa hiện bài (video đang xử lý), đợi vài phút rồi gọi lại. Facebook chỉ cho sửa bài được tạo bằng cùng ứng dụng của token. Bài ẢNH đã đăng: Facebook có thể trả ok mà nhãn vẫn không hiện — đừng khẳng định nhãn đã hiện; muốn chắc thì đăng ảnh mới với ai_label: true.",
    inputSchema: obj({
      posts: { type: "array", minItems: 1, maxItems: MAX_LABELS, items: obj({
        page_id: { type: "string", description: "id Trang" }, post_id: { type: "string", description: "postId trong kết quả publish_to_pages, hoặc id bài dạng idTrang_idBài" },
      }, ["page_id", "post_id"]) },
      ai_label: { type: "boolean", description: "true (mặc định) = gắn nhãn, false = bỏ nhãn" },
    }, ["posts"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    run: async (owner, a) => {
      if (a.ai_label != null && typeof a.ai_label !== "boolean") bad("ai_label: phải là true hoặc false");
      const posts = (Array.isArray(a.posts) ? a.posts as Array<Record<string, unknown> | null> : []).map((p) => ({ pageId: String(p?.page_id ?? ""), postId: String(p?.post_id ?? "") }));
      if (!posts.length) bad("posts: cần danh sách {page_id, post_id}");
      if (posts.length > MAX_LABELS) bad(`posts: tối đa ${MAX_LABELS} bài mỗi lần`);
      const tokensOf = await tokensForPages(owner, posts.map((p) => p.pageId));
      const results = [];
      for (const p of posts) results.push({ page_id: p.pageId, post_id: p.postId, ...(await setAiLabel(p.pageId, p.postId, a.ai_label !== false, tokensOf(p.pageId))) });
      return { aiLabel: a.ai_label !== false, results };
    },
  },
  {
    name: "list_scheduled_posts", title: "Bài đang hẹn giờ trên Trang",
    description: "Bài đã lên lịch, chưa đăng của Facebook Page, sớm nhất trước: id bài, nội dung, giờ lên (UTC), ảnh, loại, link. Đọc thẳng từ Facebook. Chỉ đọc. more = true: Trang còn bài hẹn khác ngoài 100 bài này.",
    inputSchema: obj({
      page_ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10, description: "id Trang (list_facebook_pages); tối đa 10 mỗi lần" },
    }, ["page_ids"]),
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: async (owner, a) => {
      const pageIds = [...new Set((Array.isArray(a.page_ids) ? a.page_ids : []).map(String))];
      if (!pageIds.length || !pageIds.every((x) => /^\d+$/.test(x))) bad("page_ids: cần id Trang (list_facebook_pages)");
      if (pageIds.length > 10) bad("page_ids: tối đa 10 Trang mỗi lần");
      const tokensOf = await tokensForPages(owner, pageIds);
      const read = await fetchScheduledBatch(pageIds.map((pageId) => ({ pageId, candidates: tokensOf(pageId) })), 100);
      return { results: Object.fromEntries(Object.entries(read).map(([id, r]) => [id, "error" in r ? r : {
        total: r.scheduled.length, more: r.scheduled.length >= 100,
        posts: [...r.scheduled].sort((x, y) => (x.scheduledTime ?? "9").localeCompare(y.scheduledTime ?? "9")),
      }])) };
    },
  },
  {
    name: "delete_page_posts", title: "Xoá bài trên Trang",
    description: "Xoá hẳn bài trên Facebook Page theo id, KHÔNG khôi phục được. Trước khi gọi: nêu rõ từng bài sẽ xoá (nội dung, giờ, Trang) và chờ người dùng đồng ý. Mặc định chỉ xoá bài còn đang hẹn giờ; bài đã lên Trang thì từ chối, trừ khi người dùng muốn xoá cả bài đã đăng và truyền published: true. Kết quả từng bài: ok kèm nội dung và giờ hẹn của bài vừa xoá, hoặc error.",
    inputSchema: obj({
      posts: { type: "array", minItems: 1, maxItems: MAX_DELETES, items: obj({
        page_id: { type: "string", description: "id Trang" }, post_id: { type: "string", description: "id bài dạng idTrang_idBài (list_scheduled_posts), hoặc postId trong kết quả publish_to_pages" },
      }, ["page_id", "post_id"]) },
      published: { type: "boolean", description: "true = cho phép xoá cả bài ĐÃ đăng. Mặc định false" },
    }, ["posts"]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    run: async (owner, a) => {
      if (a.published != null && typeof a.published !== "boolean") bad("published: phải là true hoặc false");
      const posts = (Array.isArray(a.posts) ? a.posts as Array<Record<string, unknown> | null> : []).map((p) => ({ pageId: String(p?.page_id ?? ""), postId: String(p?.post_id ?? "") }));
      if (!posts.length) bad("posts: cần danh sách {page_id, post_id}");
      if (posts.length > MAX_DELETES) bad(`posts: tối đa ${MAX_DELETES} bài mỗi lần`);
      const tokensOf = await tokensForPages(owner, posts.map((p) => p.pageId));
      return { results: await deletePagePosts(owner, posts, tokensOf, a.published === true) };
    },
  },
  {
    name: "create_image_upload_link", title: "Tải ảnh lên",
    description: "Tải ảnh lên web để đăng bài. Gọi một lần (dùng 2 giờ, cho nhiều ảnh), rồi TỰ chạy send_command bằng công cụ chạy lệnh của bạn cho từng file ảnh người dùng đã đính kèm hoặc có trong thư mục — không cần hỏi người dùng. Mỗi lần gửi trả về image.id, dùng ngay cho publish_to_pages (image_ids). JPG/PNG/GIF/WebP tối đa 6 MB; ảnh lớn hơn hoặc HEIC thì tự thu nhỏ/chuyển sang JPG trước. Không chạy được lệnh thì đưa upload_page cho người dùng.",
    inputSchema: obj({}),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async (owner, _a, origin) => {
      const l = await createUploadLink(owner, origin);
      return {
        post_url: l.postUrl,
        send_command: `curl -sS -X POST -H "X-File-Name: anh.jpg" --data-binary "@/duong/dan/anh.jpg" "${l.postUrl}"`,
        how: "Tự chạy send_command cho từng ảnh (thay đường dẫn; X-File-Name là tên file, mã hoá URL nếu có dấu/khoảng trắng). Trả về {\"image\":{\"id\":…}} → dùng id cho publish_to_pages (image_ids).",
        if_blocked: `Lệnh bị chặn mạng (403 / blocked / CONNECT tunnel failed): báo người dùng bật MỘT LẦN trong Claude: Settings → Capabilities → "Use the internet while making files" → Allowed websites → Manage → Add a website → ${l.host}, rồi mở cuộc trò chuyện mới. Lần này thì đưa họ upload_page.`,
        upload_page: l.page, expires_at: l.expiresAt, note: "Ảnh giữ 48 giờ.",
      };
    },
  },
  {
    name: "list_uploaded_images", title: "Ảnh đã tải lên",
    description: "Ảnh người dùng đã tải lên trong 48 giờ qua (trên web, qua link tải ảnh, hoặc gửi file), mới nhất trước: id, tên file, kích thước, giờ tải. Dùng id cho publish_to_pages (image_ids).",
    inputSchema: obj({ limit: { type: "integer", minimum: 1, maximum: 50, default: 20 } }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (owner, a, origin) => ({ images: await listImages(owner, origin, a.limit == null ? 20 : intArg(a.limit, "limit", 1, 50)) }),
  },
  {
    name: "create_video_upload_link", title: "Tải video lên",
    description: `Tải video lên web để đăng Facebook Page. Gọi một lần (dùng 2 giờ, cho nhiều video), rồi TỰ chạy send_command (bash) bằng công cụ chạy lệnh của bạn cho từng file — không cần hỏi người dùng. Dòng kết quả cuối có video.id và video.url (link công khai) → dùng id cho publish_to_pages (video_ids). MP4/MOV tối đa ${MAX_VIDEO_GB} GB, giữ 48 giờ.`,
    inputSchema: obj({}),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async (owner, _a, origin) => {
      const l = await createVideoUploadLink(owner, origin);
      return {
        send_command: l.command,
        how: "Tự chạy send_command trong bash cho từng video, chỉ thay đường dẫn ở F=\"…\". Lệnh gửi file theo từng phần 32 MB, mỗi phần in một dòng {\"ok\":true,…}; dòng cuối có {\"video\":{\"id\":…,\"url\":…}} → dùng id cho publish_to_pages (video_ids). Video lớn có thể mất vài phút: đặt thời gian chờ của lệnh đủ dài hoặc chạy nền. Dòng có \"error\" thì đọc lý do rồi chạy lại cả lệnh.",
        if_blocked: `Lệnh bị chặn mạng (403 / blocked / CONNECT tunnel failed): báo người dùng bật MỘT LẦN trong Claude: Settings → Capabilities → "Use the internet while making files" → Allowed websites → Manage → Add a website → ${l.host}, rồi mở cuộc trò chuyện mới.`,
        max_size_mb: MAX_VIDEO_GB * 1024, expires_at: l.expiresAt, note: "Video tự xoá sau 48 giờ.",
      };
    },
  },
  {
    name: "list_uploaded_videos", title: "Video đã tải lên",
    description: "Video đã tải lên trong 48 giờ qua (create_video_upload_link hoặc trên web), mới nhất trước: id, tên file, cỡ (byte), link công khai, hạn xoá. Dùng id cho publish_to_pages (video_ids).",
    inputSchema: obj({ limit: { type: "integer", minimum: 1, maximum: 50, default: 20 } }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (owner, a, origin) => ({ videos: await listVideos(owner, origin, a.limit == null ? 20 : intArg(a.limit, "limit", 1, 50)) }),
  },
  {
    name: "delete_uploaded_video", title: "Xoá video đã tải lên",
    description: "Xoá 1 video khỏi kho (link công khai ngừng ngay) để trả chỗ cho video sau. Video đã đăng hoặc đã hẹn giờ: truyền posts gồm MỌI Trang đã đăng (postId mà publish_to_pages trả về); chỉ xoá khi Facebook báo đã lấy và xử lý xong file (video_status = ready) ở tất cả, chưa xong thì không xoá gì — đợi vài phút rồi gọi lại. Bỏ posts chỉ khi video chưa dùng cho bài nào. Không ảnh hưởng bài trên Trang.",
    inputSchema: obj({
      id: { type: "string", description: "id video (list_uploaded_videos)" },
      posts: { type: "array", maxItems: 20, description: "Các bài dùng video này", items: obj({
        page_id: { type: "string", description: "id Trang" }, video_id: { type: "string", description: "postId trong kết quả publish_to_pages" },
      }, ["page_id", "video_id"]) },
    }, ["id"]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    run: async (owner, a) => {
      if (a.posts != null && !Array.isArray(a.posts)) bad("posts: phải là danh sách {page_id, video_id}");
      const posts = ((a.posts ?? []) as Array<Record<string, unknown> | null>).map((p) => ({ pageId: String(p?.page_id ?? ""), videoId: String(p?.video_id ?? "") }));
      if (posts.length > 20) bad("posts: tối đa 20 bài mỗi lần");
      if (posts.some((p) => !/^\d+$/.test(p.pageId) || !/^\d+$/.test(p.videoId))) bad("posts: page_id và video_id phải là dãy số (video_id = postId từ publish_to_pages)");
      if (posts.length) {
        const tokensOf = await tokensForPages(owner, posts.map((p) => p.pageId));
        const checks = [];
        for (const p of posts) checks.push({ page_id: p.pageId, video_id: p.videoId, ...(await pageVideoStatus(p.pageId, p.videoId, tokensOf(p.pageId))) });
        if (checks.some((c) => !c.ready)) return { deleted: false, reason: "Facebook chưa báo lấy xong video ở mọi Trang nên chưa xoá. Đợi vài phút rồi gọi lại.", posts: checks };
      }
      return { deleted: true, ...(await deleteVideo(owner, String(a.id ?? ""))) };
    },
  },
  {
    name: "compose_post_image", title: "Ghép chữ vào ảnh đăng bài",
    description: "Tạo ảnh đăng bài 1080×1080 (JPEG): máy chủ tự tải 1–2 ảnh gốc từ link công khai, cắt theo điểm cần giữ, ghép nhãn đỏ, tiêu đề vàng, dòng phụ và nguồn ảnh, rồi lưu vào kho ảnh đã tải lên (48 giờ). Trả về {id, url, width, height, size}; dùng id ngay cho publish_to_pages (image_ids). Chỉ nhận ảnh từ upload.wikimedia.org và live.staticflickr.com, tối đa 15 MB mỗi ảnh. Chữ tự in hoa và tự thu nhỏ cho vừa khung: headline dưới ~12 ký tự thì chữ to nhất. Không dùng emoji.",
    inputSchema: obj({
      layout: { type: "string", enum: ["single", "split"], description: "single = 1 ảnh phủ kín; split = 2 ảnh cạnh nhau (trái, phải)" },
      photos: {
        type: "array", minItems: 1, maxItems: 2, description: "1 ảnh cho single, 2 ảnh cho split",
        items: obj({
          url: { type: "string", description: "Link trực tiếp tới file ảnh (https://upload.wikimedia.org/… hoặc https://live.staticflickr.com/…)" },
          focus_x: { type: "number", minimum: 0, maximum: 1, default: 0.5, description: "Điểm cần giữ khi cắt, theo chiều ngang (0 = trái, 1 = phải)" },
          focus_y: { type: "number", minimum: 0, maximum: 1, default: 0.3, description: "Điểm cần giữ khi cắt, theo chiều dọc (0 = trên, 1 = dưới)" },
        }, ["url"]),
      },
      tag: { type: "string", maxLength: 60, description: "Nhãn nhỏ góc trên trái" },
      headline: { type: "string", minLength: 1, maxLength: 60, description: "Tiêu đề lớn" },
      subline: { type: "string", maxLength: 100, description: "Câu hỏi hoặc dòng phụ dưới tiêu đề" },
      credit: { type: "string", maxLength: 160, description: 'Nguồn ảnh, ví dụ "Photo: Erik Drost, CC BY 2.0"' },
      filename: { type: "string", maxLength: 120, description: "Tên file lưu" },
    }, ["layout", "photos", "headline"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    run: async (owner, a, origin) => composePostImage(owner, a, origin),
  },
  {
    name: "cancel_job", title: "Hủy lệnh đang chờ",
    description: "Hủy một lệnh chưa chạy (đang chờ máy nhận). Lệnh đang chạy thì dùng close_browser.",
    inputSchema: obj({ job_id: { type: "string" } }, ["job_id"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (owner, a) => {
      if (typeof a.job_id !== "string" || !a.job_id) bad("job_id: bắt buộc (từ list_jobs)");
      return service.cancel(owner, a.job_id as string);
    },
  },
  {
    name: "list_web_api", title: "Danh sách API của website",
    description: "Mọi tính năng của website dưới dạng API (TikTok, danh mục, trình duyệt/proxy, Facebook, Insight/Page, YouTube Bookmark, NexLev, quản trị): đường dẫn, phương thức, tham số. Dùng khi các công cụ khác chưa có tính năng cần làm, rồi gọi bằng call_web_api.",
    inputSchema: obj({ area: { type: "string", description: "Chỉ một khu vực: tiktok | danh-muc | trinh-duyet | facebook | insight | youtube | admin. Bỏ trống = tất cả." } }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (_owner, a) => listWebApi(a.area),
  },
  {
    name: "call_web_api", title: "Gọi API của website",
    description: "Thực hiện bất kỳ thao tác nào trên website như chính người dùng (cùng quyền, cùng kiểm tra): đọc, thêm, sửa, xóa tài khoản TikTok/Facebook, nhóm, proxy, token, Trang, kênh YouTube… Lấy path/tham số từ list_web_api. Thao tác xóa/sửa/bình luận công khai: xác nhận với người dùng trước.",
    inputSchema: obj({
      method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
      path: { type: "string", description: "Đường dẫn API, vd accounts, accounts/123, browser/state, insight/tokens (có hoặc không có /api/)" },
      query: { type: "object", description: "Tham số URL, vd {q: \"abc\", page: 2}", additionalProperties: true },
      body: { type: "object", description: "Dữ liệu JSON gửi kèm (POST/PUT/PATCH/DELETE)", additionalProperties: true },
    }, ["method", "path"]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    run: async (owner, a, origin) => callWebApi(owner, origin, a),
  },
];

// ── JSON-RPC ────────────────────────────────────────────────────────────────────────────────
type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Args };
const ok = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });
const err = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** Handle one JSON-RPC message for this owner. Returns null for notifications (no reply). */
export async function handleRpc(owner: number, msg: Rpc, origin = "https://social-manager.local"): Promise<object | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return err(msg?.id, -32600, "Invalid Request");
  const isNotification = msg.id === undefined;
  if (isNotification) return null; // notifications/initialized, notifications/cancelled…
  switch (msg.method) {
    case "initialize": {
      const asked = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "";
      return ok(msg.id, {
        protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO, instructions: INSTRUCTIONS,
      });
    }
    case "ping": return ok(msg.id, {});
    case "tools/list":
      return ok(msg.id, { tools: TOOLS.map(({ run: _run, ...t }) => t) });
    case "tools/call": {
      const name = msg.params?.name;
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return err(msg.id, -32602, `Không có công cụ ${String(name)}`);
      const args = (msg.params?.arguments && typeof msg.params.arguments === "object" ? msg.params.arguments : {}) as Args;
      try {
        const data = await tool.run(owner, args, origin);
        return ok(msg.id, { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: false });
      } catch (e) {
        // Tool errors go back to Claude as a result it can read and act on (not a protocol error).
        const message = e instanceof AuthError ? e.message : "Lỗi máy chủ khi chạy công cụ";
        return ok(msg.id, { content: [{ type: "text", text: message }], isError: true });
      }
    }
    default:
      return err(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}
