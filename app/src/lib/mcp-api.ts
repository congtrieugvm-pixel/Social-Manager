// MCP bridge to the whole website: lets Claude call any of the website's own API routes as the user
// that owns the MCP key (list_web_api / call_web_api in mcp-server.ts). The route handler runs
// in-process with a synthetic request inside runAsUser(), so it sees exactly that user — the same
// owner scoping, admin checks, limits and validation as when the user clicks on the website.
// Routes that are not "the user using the website" are left out on purpose: sign-in/out, OAuth
// redirects, cron, the Windows program's own endpoints, the MCP / extension key routes.

import { AuthError, runAsUser } from "@/lib/auth";
import { encodeBodyHeader } from "@/lib/req-body";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Handler = (req: Request, ctx: { params: Promise<Record<string, string | string[]>> }) => Promise<Response> | Response;
type RouteModule = Partial<Record<Method, Handler>>;
interface ApiRoute { path: string; area: string; load: () => Promise<unknown>; methods: Partial<Record<Method, string>> }

// ── catalog ─────────────────────────────────────────────────────────────────────────────────
/** The list + one-item routes of a simple category (groups, statuses…). */
function catalogPair(name: string, label: string, list: () => Promise<unknown>, one: () => Promise<unknown>): ApiRoute[] {
  return [
    { area: "danh-muc", path: name, load: list, methods: { GET: `Danh sách ${label}`, POST: `Thêm ${label}. body: {name, color?}` } },
    { area: "danh-muc", path: `${name}/[id]`, load: one, methods: { PATCH: `Sửa ${label}. body: {name?, color?}`, DELETE: `Xóa ${label}` } },
  ];
}

// path: segments; "[id]" = one path segment (an id). Body = JSON object; query = URL params.
export const API_ROUTES: ApiRoute[] = [
  // TikTok accounts (trang chủ)
  { area: "tiktok", path: "accounts", load: () => import("@/app/api/accounts/route"), methods: {
    GET: "Danh sách tài khoản TikTok (đầy đủ cột như bảng trên web). query: q (tìm), group (id nhóm | 'none'), status (id), sort, dir (asc|desc), page, limit" } },
  { area: "tiktok", path: "accounts/[id]", load: () => import("@/app/api/accounts/[id]/route"), methods: {
    GET: "Chi tiết 1 tài khoản (kèm mật khẩu, email, 2FA… đã giải mã)",
    PATCH: "Sửa tài khoản. body: username, note, password, email, emailPassword, twofa, recoveryEmail, mailToken, mailClientId, groupId, statusId, countryId, machineId, employeeId (chỉ gửi trường cần đổi)",
    DELETE: "Xóa tài khoản" } },
  { area: "tiktok", path: "accounts/[id]/hotmail-code", load: () => import("@/app/api/accounts/[id]/hotmail-code/route"), methods: {
    POST: "Đọc mã xác minh mới nhất trong hộp thư Hotmail/Outlook của tài khoản. body: afterMessageId?, afterReceivedAt?",
    DELETE: "Xóa kết nối hộp thư đã lưu" } },
  { area: "tiktok", path: "accounts/[id]/hotmail-login", load: () => import("@/app/api/accounts/[id]/hotmail-login/route"), methods: {
    POST: "Đăng nhập hộp thư Hotmail của tài khoản", DELETE: "Xóa hồ sơ đăng nhập hộp thư" } },
  { area: "tiktok", path: "accounts/bulk-delete", load: () => import("@/app/api/accounts/bulk-delete/route"), methods: { POST: "Xóa nhiều tài khoản. body: {ids}" } },
  { area: "tiktok", path: "accounts/bulk-update", load: () => import("@/app/api/accounts/bulk-update/route"), methods: { POST: "Sửa hàng loạt. body: {ids, groupId?, statusId?, countryId?, machineId?, employeeId?} (null = bỏ trống)" } },
  { area: "tiktok", path: "accounts/move-group", load: () => import("@/app/api/accounts/move-group/route"), methods: { POST: "Chuyển nhóm. body: {ids, groupId}" } },
  { area: "tiktok", path: "accounts/export", load: () => import("@/app/api/accounts/export/route"), methods: { POST: "Xuất dữ liệu tài khoản. body: {ids, delimiter?, fields?: [username|password|email|twofa|emailPassword|recoveryEmail|mailToken|mailClientId]}" } },
  { area: "tiktok", path: "accounts/import", load: () => import("@/app/api/accounts/import/route"), methods: {
    POST: "Xem trước nhập tài khoản (không lưu). body: {text (mỗi dòng 1 tài khoản), delimiter?, groupId?, order?: [username,password,email,twofa,emailPassword,recoveryEmail,mailToken,mailClientId,note,skip]}",
    PUT: "Nhập tài khoản (lưu). body giống POST" } },
  { area: "tiktok", path: "accounts/fetch-avatar", load: () => import("@/app/api/accounts/fetch-avatar/route"), methods: { POST: "Cập nhật ảnh đại diện từ TikTok. body: {ids} (≤5 mỗi lần)" } },
  { area: "tiktok", path: "accounts/fetch-follow", load: () => import("@/app/api/accounts/fetch-follow/route"), methods: { POST: "Cập nhật follower/following/like. body: {ids} (≤5)" } },
  { area: "tiktok", path: "accounts/fetch-videos", load: () => import("@/app/api/accounts/fetch-videos/route"), methods: { POST: "Cập nhật số video/lượt xem. body: {ids} (≤5)" } },
  { area: "tiktok", path: "accounts/selection", load: () => import("@/app/api/accounts/selection/route"), methods: { POST: "Lấy id tài khoản theo nhóm. body: {groups: [id nhóm | 'none']}" } },
  { area: "tiktok", path: "accounts/transfer", load: () => import("@/app/api/accounts/transfer/route"), methods: { POST: "Chuyển/sao chép tài khoản sang người dùng khác. body: {ids, toUsername, mode: 'move'|'copy'}" } },
  // Danh mục
  ...catalogPair("groups", "nhóm", () => import("@/app/api/groups/route"), () => import("@/app/api/groups/[id]/route")),
  ...catalogPair("statuses", "trạng thái", () => import("@/app/api/statuses/route"), () => import("@/app/api/statuses/[id]/route")),
  ...catalogPair("countries", "quốc gia", () => import("@/app/api/countries/route"), () => import("@/app/api/countries/[id]/route")),
  ...catalogPair("machines", "máy", () => import("@/app/api/machines/route"), () => import("@/app/api/machines/[id]/route")),
  ...catalogPair("employees", "nhân viên", () => import("@/app/api/employees/route"), () => import("@/app/api/employees/[id]/route")),
  // Trình duyệt (máy Windows)
  { area: "trinh-duyet", path: "browser/[...path]", load: () => import("@/app/api/browser/[...path]/route"), methods: {
    GET: "browser/state (máy, cửa sổ, lệnh) · browser/scenarios (kịch bản đăng) · browser/files?job=<jobId> (video chưa đăng trong thư mục, sau browser/files/list) · browser/dashboard?q=&ids=1,2",
    POST: "browser/jobs {kind: open|close|post|hide|feed|rename|rewards, ids, deviceId, …; post: scenarioId, dayEpoch, files? {accountId: [tên file]} = chọn file riêng cho từng tài khoản} · browser/files/list {deviceId, scenarioId} → jobId · browser/jobs/cancel {id} · browser/proxies/save {id?, name, server (nhiều dòng = nhiều proxy), groupName?, enabled?} · browser/proxies/delete {id} · browser/proxies/group {ids, groupName} · browser/proxies/distribute {groupName, ids} · browser/account-proxy {accountId, mode: inherit|custom|direct, proxyId?} · browser/assign {proxyId|null, groupId? | ids?} · browser/scenarios/save {id?, name, folder (D:\\Videos), caption, …} · browser/scenarios/delete {id} · browser/posting/save {ids, deviceId, …} · browser/registrations/create {lines, groupId?, proxyGroup?, deviceId} · browser/pairings (mã ghép máy mới) · browser/devices/settings {id, maxWindows} · browser/devices/revoke {id} · browser/profiles/relocate {accountId, deviceId}" } },
  // Facebook
  { area: "facebook", path: "facebook/accounts", load: () => import("@/app/api/facebook/accounts/route"), methods: {
    GET: "Danh sách tài khoản Facebook. query: page, q, group, sort, dir",
    POST: "Thêm tài khoản Facebook. body: {username, password?, email?, twofa?, emailPassword?, token?, note?, groupId?}" } },
  { area: "facebook", path: "facebook/accounts/[id]", load: () => import("@/app/api/facebook/accounts/[id]/route"), methods: { GET: "Chi tiết", PATCH: "Sửa (các trường như khi thêm)", DELETE: "Xóa" } },
  { area: "facebook", path: "facebook/accounts/[id]/hotmail-login", load: () => import("@/app/api/facebook/accounts/[id]/hotmail-login/route"), methods: { POST: "Đăng nhập hộp thư", DELETE: "Xóa hồ sơ hộp thư" } },
  { area: "facebook", path: "facebook/accounts/bulk-delete", load: () => import("@/app/api/facebook/accounts/bulk-delete/route"), methods: { POST: "Xóa nhiều. body: {ids}" } },
  { area: "facebook", path: "facebook/accounts/bulk-update", load: () => import("@/app/api/facebook/accounts/bulk-update/route"), methods: { POST: "Sửa hàng loạt. body: {ids, groupId?, …}" } },
  { area: "facebook", path: "facebook/accounts/import", load: () => import("@/app/api/facebook/accounts/import/route"), methods: { POST: "Xem trước nhập. body: {text, delimiter?, groupId?, order?}", PUT: "Nhập (lưu)" } },
  { area: "facebook", path: "facebook/accounts/refresh-avatar", load: () => import("@/app/api/facebook/accounts/refresh-avatar/route"), methods: { POST: "Cập nhật ảnh đại diện. body: {ids}" } },
  { area: "facebook", path: "facebook/accounts/refresh-info", load: () => import("@/app/api/facebook/accounts/refresh-info/route"), methods: { POST: "Cập nhật thông tin từ token. body: {ids}" } },
  // Insight (Facebook Page)
  { area: "insight", path: "insight/tokens", load: () => import("@/app/api/insight/tokens/route"), methods: { GET: "Các token Facebook đã lưu", POST: "Thêm token. body: {token, label?}" } },
  { area: "insight", path: "insight/tokens/[id]", load: () => import("@/app/api/insight/tokens/[id]/route"), methods: { PATCH: "Đổi tên token. body: {label}", DELETE: "Xóa token" } },
  { area: "insight", path: "insight/tokens/[id]/pages", load: () => import("@/app/api/insight/tokens/[id]/pages/route"), methods: { GET: "Reload token: đọc lại danh sách Trang từ Facebook; trả pages (addedAt = lúc Trang được thêm vào token), added (Trang mới), removed, fetchedAt" } },
  { area: "insight", path: "insight/tokens/[id]/reveal", load: () => import("@/app/api/insight/tokens/[id]/reveal/route"), methods: { GET: "Lấy chuỗi token đầy đủ (bí mật — chỉ khi người dùng yêu cầu)" } },
  { area: "insight", path: "insight/snapshots", load: () => import("@/app/api/insight/snapshots/route"), methods: { GET: "Dữ liệu Insight đã lưu. query: kind = reach | pages | posts | earnings" } },
  { area: "insight", path: "insight/reach", load: () => import("@/app/api/insight/reach/route"), methods: { GET: "Reach 1 Trang. query: pageId, tokens (id token, cách nhau dấu phẩy)" } },
  { area: "insight", path: "insight/reach-batch", load: () => import("@/app/api/insight/reach-batch/route"), methods: { POST: "Reach nhiều Trang. body: {pages: [{pageId, tokens: [id token]}]}" } },
  { area: "insight", path: "insight/earnings", load: () => import("@/app/api/insight/earnings/route"), methods: { GET: "Thu nhập kiếm tiền nội dung của 1 Trang theo ngày. Nên dùng tool get_page_earnings. query: pageId, tokens (id token, cách nhau dấu phẩy), days (1–90, mặc định 28) hoặc from, to (YYYY-MM-DD)" } },
  { area: "insight", path: "insight/earnings-batch", load: () => import("@/app/api/insight/earnings-batch/route"), methods: { POST: "Thu nhập kiếm tiền từng ngày trong 90 ngày của nhiều Trang (tab Thu nhập). body: {pages: [{pageId, tokens: [id token]}]}" } },
  { area: "insight", path: "insight/posts-batch", load: () => import("@/app/api/insight/posts-batch/route"), methods: { POST: "Bài viết gần đây nhiều Trang. body: {pages: [{pageId, tokens}]}" } },
  { area: "insight", path: "insight/publish", load: () => import("@/app/api/insight/publish/route"), methods: { POST: "Đăng / hẹn giờ bài lên Trang (công khai). Nên dùng tool publish_to_pages" } },
  { area: "insight", path: "insight/posts-delete", load: () => import("@/app/api/insight/posts-delete/route"), methods: { POST: "Xoá hẳn bài trên Trang (không khôi phục được; hỏi người dùng trước, nêu rõ bài nào). Chỉ xoá bài đang hẹn giờ; bài đã đăng thì thêm published: true. Nên dùng tool delete_page_posts. body: {posts: [{pageId, postId, tokens: [id token]}], published?: boolean}" } },
  { area: "insight", path: "insight/ai-label", load: () => import("@/app/api/insight/ai-label/route"), methods: { POST: "Gắn / bỏ nhãn AI cho bài đã đăng hoặc đã hẹn giờ. Nên dùng tool set_ai_label. body: {posts: [{pageId, postId, tokens: [id token]}], on?: boolean}" } },
  { area: "insight", path: "media", load: () => import("@/app/api/media/route"), methods: {
    GET: "Ảnh đã tải lên để đăng bài (48 giờ). Tải ảnh mới: tool create_image_upload_link",
    DELETE: "Xoá ảnh đã tải. query: id" } },
  { area: "insight", path: "media/videos", load: () => import("@/app/api/media/videos/route"), methods: {
    GET: "Video đã tải lên để đăng bài (48 giờ). Tải video mới: tool create_video_upload_link",
    DELETE: "Xoá video đã tải, trả lại chỗ trong kho. query: id. KHÔNG kiểm tra Facebook đã lấy file chưa — video đã đăng/hẹn giờ thì dùng tool delete_uploaded_video kèm posts" } },
  { area: "insight", path: "insight/groups",load: () => import("@/app/api/insight/groups/route"), methods: { GET: "Nhóm Trang", POST: "Thêm nhóm Trang. body: {name, color?, parentId?} (parentId = id nhóm mẹ để tạo nhóm con; tối đa 2 cấp)" } },
  { area: "insight", path: "insight/groups/[id]", load: () => import("@/app/api/insight/groups/[id]/route"), methods: { PATCH: "Sửa nhóm Trang. body: {name?, color?, parentId?} (parentId null = đưa ra ngoài nhóm mẹ)", DELETE: "Xóa nhóm Trang (nhóm con được giữ lại, thành nhóm ngoài)" } },
  { area: "insight", path: "insight/assign", load: () => import("@/app/api/insight/assign/route"), methods: { POST: "Gán Trang vào nhóm. body: {pageIds, groupId (null = bỏ nhóm)}" } },
  { area: "insight", path: "insight/autocomment", load: () => import("@/app/api/insight/autocomment/route"), methods: { GET: "Các luật tự bình luận", POST: "Thêm luật. body: {targetType: 'page'|'group', targetId, comments: [..], enabled?}" } },
  { area: "insight", path: "insight/autocomment/[id]", load: () => import("@/app/api/insight/autocomment/[id]/route"), methods: { PATCH: "Sửa luật (comments, enabled…)", DELETE: "Xóa luật" } },
  { area: "insight", path: "insight/autocomment/run", load: () => import("@/app/api/insight/autocomment/run/route"), methods: { POST: "Chạy tự bình luận ngay (bình luận công khai — xác nhận trước)" } },
  // YouTube (Bookmark Key) + NexLev
  { area: "youtube", path: "youtube/channels", load: () => import("@/app/api/youtube/channels/route"), methods: { GET: "Kênh YouTube đã lưu + nhóm", POST: "Thêm kênh. body: {links: [link kênh], groupId?, note?}" } },
  { area: "youtube", path: "youtube/channels/[id]", load: () => import("@/app/api/youtube/channels/[id]/route"), methods: { PATCH: "Sửa kênh (note, groupId…)", DELETE: "Xóa kênh", POST: "Đánh dấu đã xem video mới" } },
  { area: "youtube", path: "youtube/groups", load: () => import("@/app/api/youtube/groups/route"), methods: { POST: "Thêm nhóm kênh. body: {name, color?}" } },
  { area: "youtube", path: "youtube/groups/[id]", load: () => import("@/app/api/youtube/groups/[id]/route"), methods: { PATCH: "Sửa nhóm kênh", DELETE: "Xóa nhóm kênh" } },
  { area: "youtube", path: "youtube/refresh", load: () => import("@/app/api/youtube/refresh/route"), methods: { POST: "Cập nhật số liệu kênh. body: {ids}" } },
  { area: "youtube", path: "nexlev", load: () => import("@/app/api/nexlev/route"), methods: {
    POST: "Nghiên cứu niche NexLev (tốn quota). body: {mode:'search', query, type?, sortBy?} | {mode:'similar', channel, level?} | {mode:'niche', channel} | {mode:'finder', query, page?, minSubscribers?…} | {mode:'outliers', query?, page?, minOutlierScore?…}" } },
  // Quản trị (chỉ admin)
  { area: "admin", path: "admin/users", load: () => import("@/app/api/admin/users/route"), methods: { GET: "Người dùng website (admin)", POST: "Tạo người dùng. body: {username, password, role: 'user'|'admin'}" } },
  { area: "admin", path: "admin/users/[id]", load: () => import("@/app/api/admin/users/[id]/route"), methods: { PATCH: "Sửa người dùng. body: {username?, password?, role?, isActive?}", DELETE: "Xóa người dùng" } },
];

// ── matching ────────────────────────────────────────────────────────────────────────────────
/** "/api/accounts/12?x=1" → segments ["accounts","12"] + query. Refuses "..", empty segments. */
function splitPath(raw: string): { segments: string[]; query: URLSearchParams } {
  const s = raw.trim().replace(/^https?:\/\/[^/]+/i, "");
  const [p, q = ""] = s.split("?", 2);
  const segments = p.replace(/^\/+|\/+$/g, "").replace(/^api\//, "").split("/").map((x) => decodeURIComponent(x));
  if (!segments.length || segments.some((x) => !x || x === "." || x === ".." || x.length > 120)) throw new AuthError("path không hợp lệ", 400);
  return { segments, query: new URLSearchParams(q) };
}

export function matchRoute(segments: string[]): { route: ApiRoute; params: Record<string, string | string[]> } | null {
  for (const route of API_ROUTES) {
    const pat = route.path.split("/");
    const params: Record<string, string | string[]> = {};
    let ok = true;
    for (let i = 0; i < pat.length; i++) {
      const p = pat[i];
      if (p.startsWith("[...")) {
        const rest = segments.slice(i);
        if (!rest.length) { ok = false; break; }
        params[p.slice(4, -1)] = rest;
        return route.path === "browser/[...path]" && ["agent", "release"].includes(rest[0]) ? null : { route, params };
      }
      if (i >= segments.length) { ok = false; break; }
      if (p.startsWith("[")) params[p.slice(1, -1)] = segments[i];
      else if (p !== segments[i]) { ok = false; break; }
    }
    if (ok && pat.length === segments.length) return { route, params };
  }
  return null;
}

// ── calling ─────────────────────────────────────────────────────────────────────────────────
const MAX_TEXT = 120_000;

/** Run one website API route as `owner`. Returns the HTTP status and the JSON (or text) body. */
export async function callWebApi(owner: number, origin: string, input: { method?: unknown; path?: unknown; query?: unknown; body?: unknown }) {
  const method = String(input.method ?? "GET").toUpperCase() as Method;
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) throw new AuthError("method: GET | POST | PUT | PATCH | DELETE", 400);
  if (typeof input.path !== "string" || !input.path.trim()) throw new AuthError("path: bắt buộc (xem list_web_api)", 400);
  const { segments, query } = splitPath(input.path);
  const hit = matchRoute(segments);
  if (!hit) throw new AuthError(`Không có API "${segments.join("/")}" (xem list_web_api)`, 404);
  if (!hit.route.methods[method]) throw new AuthError(`${hit.route.path} không hỗ trợ ${method} — dùng ${Object.keys(hit.route.methods).join(", ")}`, 405);
  if (input.query && typeof input.query === "object") {
    for (const [k, v] of Object.entries(input.query as Record<string, unknown>)) if (v != null) query.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  const body = input.body ?? {};
  if (method !== "GET" && (typeof body !== "object" || body === null)) throw new AuthError("body: phải là object JSON", 400);

  const mod = (await hit.route.load()) as RouteModule;
  const handler = mod[method];
  if (!handler) throw new AuthError(`${hit.route.path} không hỗ trợ ${method}`, 405);
  const qs = query.toString();
  const url = `${origin}/api/${segments.map(encodeURIComponent).join("/")}${qs ? `?${qs}` : ""}`;
  const headers: Record<string, string> = { origin, "x-mcp": "1" };
  if (method !== "GET") headers["x-body"] = encodeBodyHeader(body);
  const req = new Request(url, { method, headers });

  let res: Response;
  try {
    res = await runAsUser(owner, async () => handler(req, { params: Promise.resolve(hit.params) }));
  } catch (e) {
    if (e instanceof AuthError) return { status: e.status, data: { error: e.message } };
    throw e;
  }
  const type = res.headers.get("content-type") ?? "";
  if (res.status >= 300 && res.status < 400) return { status: res.status, data: { redirect: res.headers.get("location") } };
  if (!/json|text/.test(type)) return { status: res.status, data: { note: `Kết quả không phải văn bản (${type || "không rõ"})` } };
  const text = await res.text();
  let data: unknown = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  if (text.length > MAX_TEXT) {
    return { status: res.status, truncated: true, data: text.slice(0, MAX_TEXT) + "…", note: "Kết quả quá dài — thu hẹp bằng query (page, limit, q…)" };
  }
  return { status: res.status, data };
}

/** The catalog for list_web_api, optionally one area. */
export function listWebApi(area?: unknown) {
  const want = typeof area === "string" ? area.trim().toLowerCase() : "";
  const areas = [...new Set(API_ROUTES.map((r) => r.area))];
  return {
    areas,
    note: "Gọi bằng call_web_api {method, path, query?, body?}. [id] = thay bằng id thật. Kết quả giống hệt khi người dùng thao tác trên web.",
    routes: API_ROUTES.filter((r) => !want || r.area === want).map((r) => ({ area: r.area, path: r.path, methods: r.methods })),
  };
}
