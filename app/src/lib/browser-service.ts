import { and, eq, ne, inArray, lt, gt, isNull, desc, asc, like, sql } from "drizzle-orm";
import { db } from "./db";
import { accounts, groups, appUsers, browserProxies as proxies, browserDevices as devices, browserPairings as pairings, browserProfiles as profiles, browserJobs as jobs, browserProxyChecks as checks } from "./db/schema";
import { encrypt, decrypt } from "./crypto";
import { AuthError, findUserByUsername, verifyPassword } from "./auth";
import { browserLoginAttempts, browserPosting, postScenarios, browserRegistrations as registrations } from './db/browser-schema';
import { previewFiles } from './browser-preview';
import { cleanFolderFiles, isVideoName, type FolderListing } from './folder-files';
import { cleanRewards } from './rewards';

export const now = () => Math.floor(Date.now() / 1000);
export const uuid = () => crypto.randomUUID();
export function fail(message: string, status = 400): never { throw new AuthError(message, status); }
export function id(value: unknown): number { if (!Number.isSafeInteger(value) || Number(value) < 1) fail("ID không hợp lệ"); return Number(value); }
export function str(value: unknown, max = 120): string { if (typeof value !== "string" || !value.trim() || value.length > max) fail("Giá trị không hợp lệ"); return value.trim(); }
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const hash = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), n => n.toString(16).padStart(2, "0")).join("");
export const token = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
const pending = ["queued", "claimed"];
const active = [...pending, "running"];
const statuses = ["starting", "open", "needs_verification", "unverified", "logged_in", "wrong_account", "closed", "error", "interrupted"];
const errorCodes = ["REWARDS_MANUAL", "REWARDS_FAILED", "PROXY_FAILED", "PROXY_AUTH", "PROXY_DOWN", "BROWSER_FAILED", "PROFILE_BUSY", "LOGIN_MANUAL", "WRONG_PASSWORD", "NETWORK", "INTERRUPTED", "CONFIG_CHANGED", "CLOSED", 'FOLDER_EMPTY', 'FOLDER_INVALID', 'FILE_MISSING', 'FILE_USED', 'POST_UNKNOWN', 'POST_MANUAL', 'POST_SCHEDULE_MANUAL', 'UPLOAD_FAILED', 'FILE_CHANGED', 'HIDE_MANUAL', 'HIDE_FAILED', 'FEED_MANUAL', 'FEED_FAILED', 'RENAME_FAILED', 'RENAME_TAKEN', 'RENAME_LIMIT', 'PASSWORD_FAILED', 'PASSWORD_UNKNOWN', 'PASSWORD_NO_MAIL'];
const atLeast = (version: string, [a, b, c]: [number, number, number]) => {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return false;
  const [x, y, z] = version.split('.').map(Number);
  return x !== a ? x > a : y !== b ? y > b : z >= c;
};
/** Progress of an "Ẩn bài" job, stored in browser_jobs.result. Counters + a short message only. */
function feedProgress(raw: unknown) {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(1e6, Math.round(v)) : 0);
  const status = ['completed', 'stopped', 'error'].includes(r.status as string) ? (r.status as string) : undefined;
  return { watched: n(r.watched), liked: n(r.liked), message: typeof r.message === 'string' ? r.message.slice(0, 300) : '', ...(status ? { status } : {}) };
}
function hideProgress(raw: unknown) {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(1e6, Math.round(v)) : 0);
  return {
    changed: n(r.changed), skipped: n(r.skipped), scanned: n(r.scanned),
    message: typeof r.message === 'string' ? r.message.slice(0, 300) : '',
    status: ['completed', 'stopped', 'error'].includes(r.status as string) ? (r.status as string) : null,
  };
}
/** What the agent reports for a task whose window is not there (its own `open` job failed). */
const NO_WINDOW_ERRORS = ['HIDE_MANUAL', 'FEED_MANUAL', 'POST_MANUAL', 'RENAME_FAILED', 'PASSWORD_FAILED', 'REWARDS_MANUAL'];
const code = (v: unknown) => typeof v === "string" && errorCodes.includes(v) ? v : "BROWSER_FAILED";

export function normalizeServer(value: unknown): string {
  const raw = str(value, 300);
  let u: URL; try { u = new URL(raw); } catch { return fail("Proxy cần dạng http://host:port, https://host:port hoặc socks5://host:port"); }
  if (!["http:", "https:", "socks5:"].includes(u.protocol) || !u.hostname || u.username || u.password || u.search || u.hash || (u.pathname && u.pathname !== "/")) fail("Proxy không hợp lệ; nhập username/password ở ô riêng");
  // URL normalizes default HTTP ports away.
  const port = Number(u.port || (u.protocol === "http:" ? 80 : u.protocol === "https:" ? 443 : 0));
  if (port < 1 || port > 65535) fail("Port proxy phải từ 1 đến 65535");
  return `${u.protocol}//${u.hostname}:${port}`;
}

/** Parse a single pasted proxy string into server + credentials, so the user can paste one
 *  value and save. Accepts: host:port@user@pass (the standard we show), host:port,
 *  user:pass@host:port, host:port:user:pass, and scheme://[user:pass@]host:port. Default
 *  scheme is http://. The caller still runs the result through normalizeServer(). */
export function parseProxyInput(value: unknown): { server: string; username: string; password: string } {
  const raw = str(value, 400).trim();
  if (!raw) fail("Nhập proxy, ví dụ 1.2.3.4:8000@user@pass");
  const splitCreds = (s: string): [string, string] => { const i = s.indexOf(":"); return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1)]; };
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  if (hasScheme) {
    let u: URL; try { u = new URL(raw); } catch { return { server: raw, username: "", password: "" }; }
    return { server: `${u.protocol}//${u.hostname}${u.port ? ":" + u.port : ""}`, username: decodeURIComponent(u.username || ""), password: decodeURIComponent(u.password || "") };
  }
  const isHostPort = (s: string) => /^[^\s:@]+:\d{1,5}$/.test(s);
  let hostPort = raw, username = "", password = "";
  if (raw.includes("@")) {
    const parts = raw.split("@");
    if (parts.length >= 3) { hostPort = parts[0]; username = parts[1]; password = parts.slice(2).join("@"); }
    else {
      const [a, b] = parts;
      if (isHostPort(a) && !isHostPort(b)) { hostPort = a; [username, password] = splitCreds(b); }
      else { hostPort = b; [username, password] = splitCreds(a); }
    }
  } else {
    const seg = raw.split(":");
    if (seg.length >= 4) { hostPort = `${seg[0]}:${seg[1]}`; username = seg[2]; password = seg.slice(3).join(":"); }
  }
  return { server: `http://${hostPort}`, username, password };
}
export async function proxyFor(owner: number, proxyId: number) {
  const [p] = await db.select().from(proxies).where(and(eq(proxies.id, proxyId), eq(proxies.ownerUserId, owner)));
  if (!p) fail("Không tìm thấy proxy", 404); return p;
}
export async function accountFor(owner: number, accountId: number) {
  const [a] = await db.select().from(accounts).where(and(eq(accounts.id, accountId), eq(accounts.ownerUserId, owner)));
  if (!a) fail("Không tìm thấy tài khoản", 404); return a;
}
type ProxyRow = typeof proxies.$inferSelect;
type ConfigAccount = { groupId: number | null; browserProxyMode: string; browserProxyId: number | null; username: string };
/** Which proxy an account's browser uses (its own, its group's, or none) — pure, so a batch of
 *  accounts can be resolved from rows loaded once (see queue()). */
function resolveConfig<A extends ConfigAccount>(a: A, groupProxy: (groupId: number) => number | null | undefined, proxyById: (id: number) => ProxyRow | undefined) {
  let proxyId = a.browserProxyMode === "custom" ? a.browserProxyId : null;
  let source = a.browserProxyMode === "custom" ? "Riêng" : "Trực tiếp";
  if (a.browserProxyMode === "inherit" && a.groupId !== null) {
    const g = groupProxy(a.groupId);
    if (g === undefined) fail("Nhóm không thuộc tài khoản website này", 409);
    proxyId = g ?? null; source = proxyId ? "Nhóm" : "Trực tiếp";
  }
  if (a.browserProxyMode === "custom" && !proxyId) fail("Chưa chọn proxy riêng", 409);
  const proxy = proxyId ? proxyById(proxyId) ?? fail("Không tìm thấy proxy", 404) : null;
  return { account: a, proxy, source, label: proxy ? `${source}: ${proxy.name}` : "Không dùng proxy", key: JSON.stringify([a.groupId, a.browserProxyMode, proxyId, proxy?.revision ?? 0, a.username]) };
}
export async function effective(owner: number, accountId: number) {
  const a = await accountFor(owner, accountId);
  let groupProxy: number | null | undefined;
  if (a.browserProxyMode === "inherit" && a.groupId !== null) {
    const [g] = await db.select({ proxyId: groups.browserProxyId }).from(groups).where(and(eq(groups.id, a.groupId), eq(groups.ownerUserId, owner)));
    groupProxy = g ? g.proxyId : undefined;
  }
  const proxyId = a.browserProxyMode === "custom" ? a.browserProxyId : groupProxy ?? null;
  const p = proxyId ? await proxyFor(owner, proxyId) : undefined;
  return resolveConfig(a, () => groupProxy, () => p);
}
export const MAX_WINDOWS = 10;
/** How long a post may wait in the queue (behind this account's other posts, or for a free window). */
const POST_TTL = 6 * 3600;
/** Steps a running post reports (agent posting.ts PostStep). */
/** A close that only makes room (not asked by the user): the agent refuses it while the window works. */
const payloadFlag = (payload: string | null, key: string) => { try { return JSON.parse(payload ?? '{}')[key] === true; } catch { return false; } };
const closeIsAuto = (payload: string | null) => payloadFlag(payload, 'auto');
const POST_STEPS = ['window', 'login', 'open', 'queue', 'file', 'caption', 'schedule', 'upload', 'submit', 'confirm'];
export async function expireJobs(owner: number) {
  await db.update(jobs).set({ state: "expired" }).where(and(eq(jobs.ownerUserId, owner), inArray(jobs.state, pending), lt(jobs.expiresAt, now())));
}
export async function dashboard(owner: number, search: string, selected: number[]) {
  await expireJobs(owner);
  const accountRows = await db.select({ id: accounts.id, username: accounts.username, groupId: accounts.groupId, mode: accounts.browserProxyMode, proxyId: accounts.browserProxyId }).from(accounts)
    .where(and(eq(accounts.ownerUserId, owner), selected.length ? inArray(accounts.id, selected) : search ? like(accounts.username, `%${search.slice(0, 80)}%`) : undefined)).orderBy(asc(accounts.username)).limit(100);
  const [ps, ds, gs, fs, js, cs] = await Promise.all([
    db.select({ id: proxies.id, name: proxies.name, server: proxies.server, enabled: proxies.enabled, revision: proxies.revision, groupName: proxies.groupName, hasUsername: sql<boolean>`(${proxies.encUsername} IS NOT NULL)`, hasPassword: sql<boolean>`(${proxies.encPassword} IS NOT NULL)` }).from(proxies).where(eq(proxies.ownerUserId, owner)),
    db.select({ id: devices.id, name: devices.name, version: devices.version, lastSeenAt: devices.lastSeenAt, revoked: devices.revoked, maxWindows: devices.maxWindows }).from(devices).where(eq(devices.ownerUserId, owner)),
    db.select({ id: groups.id, name: groups.name, proxyId: groups.browserProxyId }).from(groups).where(eq(groups.ownerUserId, owner)),
    db.select().from(profiles).where(eq(profiles.ownerUserId, owner)),
    db.select().from(jobs).where(and(eq(jobs.ownerUserId, owner), ne(jobs.kind, 'list_files'))).orderBy(desc(jobs.createdAt)).limit(100),
    db.select().from(checks).where(eq(checks.ownerUserId, owner)).orderBy(desc(checks.checkedAt)).limit(100),
  ]);
  const posting = await db.select().from(browserPosting).where(eq(browserPosting.ownerUserId, owner));
  const regs = await listRegistrations(owner);
  // Every browser profile with its TikTok username, for the window manager (not limited by the account filter).
  const windows = await db.select({ accountId: profiles.accountId, username: accounts.username, groupId: accounts.groupId }).from(profiles)
    .innerJoin(accounts, and(eq(accounts.id, profiles.accountId), eq(accounts.ownerUserId, owner))).where(eq(profiles.ownerUserId, owner));
  return { owner, now: now(), accounts: accountRows, proxies: ps, devices: ds, groups: gs, profiles: fs, jobs: js, checks: cs, posting, windows, registrations: regs, maxWindowsLimit: MAX_WINDOWS };
}
/** Light snapshot for the TikTok accounts table: machines, window status per account, recent jobs. */
export async function browserState(owner: number) {
  await expireJobs(owner);
  const [ds, fs, js] = await Promise.all([
    db.select({ id: devices.id, name: devices.name, version: devices.version, lastSeenAt: devices.lastSeenAt, maxWindows: devices.maxWindows }).from(devices).where(and(eq(devices.ownerUserId, owner), eq(devices.revoked, 0))),
    // Usernames ride along for the floating thread panel (joined, not an IN list: D1 caps bound parameters).
    db.select({ accountId: profiles.accountId, deviceId: profiles.deviceId, status: profiles.status, updatedAt: profiles.updatedAt, loggedInAt: profiles.loggedInAt, username: accounts.username }).from(profiles)
      .leftJoin(accounts, and(eq(accounts.id, profiles.accountId), eq(accounts.ownerUserId, owner))).where(eq(profiles.ownerUserId, owner)),
    db.select({ id: jobs.id, kind: jobs.kind, accountId: jobs.accountId, state: jobs.state, error: jobs.error, result: jobs.result, step: jobs.step, createdAt: jobs.createdAt, deviceId: jobs.deviceId, username: accounts.username })
      .from(jobs).leftJoin(accounts, and(eq(accounts.id, jobs.accountId), eq(accounts.ownerUserId, owner)))
      .where(and(eq(jobs.ownerUserId, owner), gt(jobs.createdAt, now() - 86400), inArray(jobs.kind, ['open', 'close', 'hide', 'feed', 'register', 'rename', 'password', 'rewards'])))
      .orderBy(desc(jobs.createdAt)).limit(300),
  ]);
  const ps = await db.select({ id: proxies.id, name: proxies.name, enabled: proxies.enabled, groupName: proxies.groupName }).from(proxies).where(eq(proxies.ownerUserId, owner)).orderBy(asc(proxies.name));
  return { now: now(), owner, devices: ds, profiles: fs, jobs: js, proxies: ps };
}

/** Set the browser proxy for one account from the TikTok accounts tab: pick an existing proxy,
 *  go direct/inherit, or paste a new proxy (host:port[:user:pass]) that is created then assigned. */
export async function setAccountProxy(owner: number, b: Record<string, unknown>) {
  const accountId = id(b.accountId);
  await accountFor(owner, accountId);
  const mode = str(b.mode);
  if (!["inherit", "custom", "direct"].includes(mode)) fail("Chế độ proxy không hợp lệ");
  let proxyId: number | null = null;
  if (mode === "custom") {
    if (b.newProxy && typeof b.newProxy === "object") {
      const np = b.newProxy as Record<string, unknown>;
      const server = normalizeServer(np.server);
      const username = typeof np.username === "string" ? np.username : "";
      const password = typeof np.password === "string" ? np.password : "";
      if ((username.length > 1024 || password.length > 1024)) fail("Thông tin xác thực proxy không hợp lệ");
      if (server.startsWith("socks5:") && (username || password)) fail("SOCKS5 có xác thực chưa được hỗ trợ; dùng HTTP/HTTPS hoặc SOCKS5 không xác thực.");
      const name = (typeof np.name === "string" && np.name.trim() ? np.name.trim() : server.replace(/^\w+:\/\//, "")).slice(0, 80);
      const [created] = await db.insert(proxies).values({
        ownerUserId: owner, name, server, enabled: 1, revision: 1,
        encUsername: username ? await encrypt(username) : null, encPassword: password ? await encrypt(password) : null,
      }).returning({ id: proxies.id });
      proxyId = created.id;
    } else {
      proxyId = id(b.proxyId);
      await proxyFor(owner, proxyId);
    }
  }
  await db.update(accounts).set({ browserProxyMode: mode, browserProxyId: mode === "custom" ? proxyId : null })
    .where(and(eq(accounts.ownerUserId, owner), eq(accounts.id, accountId)));
  return { ok: true, proxyId };
}
/** Saved posting scenarios ("kịch bản đăng"). */
const SCENARIO_MODES = ["now", "time", "window"] as const;
const intIn = (v: unknown, min: number, max: number, msg: string) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) fail(msg); return n; };
export async function listScenarios(owner: number) {
  return { scenarios: await db.select().from(postScenarios).where(eq(postScenarios.ownerUserId, owner)).orderBy(asc(postScenarios.name)) };
}
export async function saveScenario(owner: number, b: Record<string, unknown>) {
  const name = str(b.name, 60);
  const folder = str(b.folder, 500);
  if (!/^[A-Za-z]:\\/.test(folder) || folder.includes('..')) fail('Nhập đường dẫn thư mục Windows, ví dụ D:\\Videos');
  const caption = typeof b.caption === 'string' ? b.caption : '';
  if (caption.length > 2200) fail('Nội dung tối đa 2200 ký tự');
  const timeMode = SCENARIO_MODES.find(m => m === b.timeMode) ?? fail('Chọn thời gian đăng');
  const values = {
    ownerUserId: owner, name, folder, caption, updatedAt: now(),
    perAccount: intIn(b.perAccount, 1, 10, 'Số bài mỗi tài khoản từ 1 đến 10'),
    timeMode,
    atMin: timeMode === 'time' ? intIn(b.atMin, 0, 1439, 'Giờ đăng không hợp lệ') : null,
    startMin: timeMode === 'window' ? intIn(b.startMin, 0, 1439, 'Khung giờ không hợp lệ') : null,
    endMin: timeMode === 'window' ? intIn(b.endMin, 1, 1440, 'Khung giờ không hợp lệ') : null,
    deleteAfter: b.deleteAfter === true ? 1 : 0,
  };
  if (values.timeMode === 'window' && !(values.startMin! < values.endMin!)) fail('Giờ bắt đầu phải trước giờ kết thúc');
  if (b.id) {
    const updated = await db.update(postScenarios).set(values).where(and(eq(postScenarios.id, id(b.id)), eq(postScenarios.ownerUserId, owner))).returning({ id: postScenarios.id });
    if (!updated.length) fail('Không tìm thấy kịch bản', 404);
    return { ok: true, id: updated[0].id };
  }
  const [created] = await db.insert(postScenarios).values(values).returning({ id: postScenarios.id });
  return { ok: true, id: created.id };
}
export async function deleteScenario(owner: number, scenarioId: number) {
  await db.delete(postScenarios).where(and(eq(postScenarios.id, scenarioId), eq(postScenarios.ownerUserId, owner)));
  return { ok: true };
}
/** "Chọn file": ask the Windows machine which videos of a scenario's folder are still unposted.
 *  The web then reads the answer with folderFiles(). */
export async function requestFolderFiles(owner: number, b: Record<string, unknown>) {
  const deviceId = str(b.deviceId, 40);
  const [device] = await db.select().from(devices).where(and(eq(devices.id, deviceId), eq(devices.ownerUserId, owner), eq(devices.revoked, 0)));
  if (!device || device.lastSeenAt < now() - 60) fail('Máy Windows chưa kết nối hoặc đang offline', 409);
  if (!atLeast(device.version, PICK_FILES_VERSION)) fail(PICK_FILES_UPDATE, 409);
  const [scenario] = await db.select().from(postScenarios).where(and(eq(postScenarios.id, id(b.scenarioId)), eq(postScenarios.ownerUserId, owner)));
  if (!scenario) fail('Không tìm thấy kịch bản', 404);
  // Lists are only read right after they are asked for: drop the old ones.
  await db.delete(jobs).where(and(eq(jobs.ownerUserId, owner), eq(jobs.kind, 'list_files'), lt(jobs.createdAt, now() - 600)));
  const jobId = uuid();
  await db.insert(jobs).values({ id: jobId, ownerUserId: owner, deviceId, kind: 'list_files', payload: JSON.stringify({ folder: scenario.folder, shared: true }), createdAt: now(), expiresAt: now() + 120 });
  return { jobId };
}
export async function folderFiles(owner: number, jobId: string) {
  const [job] = await db.select().from(jobs).where(and(eq(jobs.id, jobId), eq(jobs.ownerUserId, owner), eq(jobs.kind, 'list_files')));
  if (!job) fail('Không tìm thấy danh sách file', 404);
  const list: FolderListing = job.result ? JSON.parse(job.result) : { parts: 0, files: [], total: 0, used: 0 };
  const state = pending.includes(job.state) && job.expiresAt < now() ? 'expired' : job.state;
  return { state, error: null, errorCode: job.error, files: list.files, total: list.total, used: list.used };
}
const PICK_FILES_VERSION: [number, number, number] = [1, 0, 37];
const PICK_FILES_UPDATE = 'Cập nhật chương trình Windows lên 1.0.37 để chọn file cho từng tài khoản';
/** The files the user picked per account ({accountId: [file names]}), checked: 1–10 plain video
 *  names for each target, and no file for two posts. Null = not picking files (next unused video). */
function pickedFiles(value: unknown, targets: number[]): Map<number, string[]> | null {
  if (value == null) return null;
  if (!isRecord(value)) fail('Danh sách file không hợp lệ');
  const picked = new Map<number, string[]>(), taken = new Set<string>();
  for (const target of targets) {
    const names = value[String(target)];
    if (!Array.isArray(names) || !names.length || names.length > 10 || !names.every(isVideoName)) fail('Mỗi tài khoản cần chọn từ 1 đến 10 file video');
    for (const name of names) {
      if (taken.has(name.toLowerCase())) fail(`File "${name}" được chọn hai lần`);
      taken.add(name.toLowerCase());
    }
    picked.set(target, names);
  }
  return picked;
}
export async function savePosting(owner: number, b: Record<string, unknown>) {
  const targets = ids(b.ids);
  const deviceId = str(b.deviceId, 40);
  const [device] = await db.select().from(devices).where(and(eq(devices.id, deviceId), eq(devices.ownerUserId, owner), eq(devices.revoked, 0)));
  if (!device) fail('Chọn máy Windows của bạn', 400);
  const folder = str(b.folder, 500);
  if (!/^[A-Za-z]:\\/.test(folder) || folder.includes('..')) fail('Nhập đường dẫn thư mục Windows, ví dụ D:\\Videos');
  const caption = typeof b.caption === 'string' ? b.caption : '';
  if (caption.length > 2200) fail('Nội dung tối đa 2200 ký tự');
  for (const aid of targets) await accountFor(owner, aid);
  for (const aid of targets) {
    const value = { accountId: aid, ownerUserId: owner, deviceId, folder, caption };
    await db.insert(browserPosting).values(value).onConflictDoUpdate({ target: browserPosting.accountId, set: value });
  }
  return { ok: true };
}
/** Proxy group name ("nhóm proxy"): trimmed, ≤ 60 characters; empty = no group. */
const groupNameOf = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, 60) : null;
export async function saveProxy(owner: number, b: Record<string, unknown>) {
  // Several proxies pasted at once (one per line) → added together, named "<name> 1", "<name> 2"…
  const lines = typeof b.server === 'string' ? b.server.split(/\r?\n/).map(l => l.trim()).filter(Boolean) : [];
  if (!b.id && lines.length > 1) return importProxies(owner, lines, str(b.name, 70), groupNameOf(b.groupName), b.enabled !== false);
  const previous = b.id ? await proxyFor(owner, id(b.id)) : null;
  for (const field of ['username', 'password']) if (b[field] !== undefined && (typeof b[field] !== 'string' || (b[field] as string).length > 1024)) fail('Thông tin xác thực proxy không hợp lệ');
  // The "Proxy" field may carry credentials inline (host:port@user@pass, user:pass@host:port, …).
  // Prefer those; fall back to the separate username/password fields if still sent by older clients.
  const parsed = parseProxyInput(b.server);
  const username = parsed.username || (typeof b.username === "string" ? b.username : "");
  const password = parsed.password || (typeof b.password === "string" ? b.password : "");
  if (username.length > 1024 || password.length > 1024) fail('Thông tin xác thực proxy không hợp lệ');
  const values = { ownerUserId: owner, name: str(b.name), server: normalizeServer(parsed.server), enabled: b.enabled === false ? 0 : 1,
    encUsername: b.clearUsername ? null : username ? await encrypt(username) : previous?.encUsername ?? null,
    encPassword: b.clearPassword ? null : password ? await encrypt(password) : previous?.encPassword ?? null,
    revision: (previous?.revision ?? 0) + 1, groupName: groupNameOf(b.groupName) };
  if (values.server.startsWith('socks5:') && (values.encUsername || values.encPassword)) fail('SOCKS5 có xác thực chưa được hỗ trợ; dùng HTTP/HTTPS hoặc SOCKS5 không xác thực.');
  if (previous) await db.update(proxies).set(values).where(and(eq(proxies.id, previous.id), eq(proxies.ownerUserId, owner)));
  else await db.insert(proxies).values(values);
  return { ok: true };
}
/** Put proxies into a group (a new name creates the group), or take them out (empty name).
 *  The group doesn't change how a proxy connects, so windows don't need reopening. */
export async function setProxyGroup(owner: number, b: Record<string, unknown>) {
  if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 500) fail('Chọn proxy');
  const list = [...new Set(b.ids.map(id))];
  const groupName = groupNameOf(b.groupName);
  for (let i = 0; i < list.length; i += 90)
    await db.update(proxies).set({ groupName }).where(and(eq(proxies.ownerUserId, owner), inArray(proxies.id, list.slice(i, i + 90))));
  return { ok: true, grouped: list.length, groupName };
}
/** Add many proxies (one per line, any format parseProxyInput accepts) into one group. A bad line
 *  is reported by its number and nothing is saved. */
async function importProxies(owner: number, lines: string[], name: string, groupName: string | null, enabled: boolean) {
  if (lines.length > 200) fail('Tối đa 200 proxy mỗi lần');
  const rows: Array<typeof proxies.$inferInsert> = [];
  for (const [i, line] of lines.entries()) {
    try {
      const parsed = parseProxyInput(line);
      const server = normalizeServer(parsed.server);
      if (parsed.username.length > 1024 || parsed.password.length > 1024) fail('Thông tin xác thực proxy không hợp lệ');
      if (server.startsWith('socks5:') && (parsed.username || parsed.password)) fail('SOCKS5 có xác thực chưa được hỗ trợ');
      rows.push({ ownerUserId: owner, name: `${name} ${i + 1}`.slice(0, 80), server, enabled: enabled ? 1 : 0, revision: 1, groupName,
        encUsername: parsed.username ? await encrypt(parsed.username) : null, encPassword: parsed.password ? await encrypt(parsed.password) : null });
    } catch (e) { fail(`Dòng ${i + 1}: ${e instanceof AuthError ? e.message : 'proxy không hợp lệ'}`); }
  }
  // 9 bound values per row; D1 allows 100 per statement.
  for (let i = 0; i < rows.length; i += 10) await db.insert(proxies).values(rows.slice(i, i + 10));
  return { ok: true, added: rows.length };
}
/** TikTok's password rule: 8–20 characters with letters, numbers and special characters. */
const validTikTokPassword = (p: string) => p.length >= 8 && p.length <= 20 && /[A-Za-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9]/.test(p);
/** accounts.password_history: [{enc, changedAt}], newest first, the last 3 (same as the account editor). */
function pushPasswordHistory(raw: string | null, enc: string | null): string | null {
  if (!enc) return raw;
  let list: Array<{ enc: string; changedAt: number }> = [];
  try { const parsed = JSON.parse(raw ?? '[]'); if (Array.isArray(parsed)) list = parsed.filter(e => e && typeof e.enc === 'string'); } catch { /* start over */ }
  return JSON.stringify([{ enc, changedAt: now() }, ...list].slice(0, 3));
}
/** A password TikTok accepts (8–20 chars with letters, numbers and a special character). */
function newTikTokPassword() {
  const pick = (set: string, n: number) => Array.from(crypto.getRandomValues(new Uint32Array(n)), v => set[v % set.length]).join('');
  const chars = (pick('ABCDEFGHJKLMNPQRSTUVWXYZ', 2) + pick('abcdefghijkmnopqrstuvwxyz', 6) + pick('23456789', 3) + pick('!@#$%', 1)).split('');
  for (let i = chars.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}
const maskEmail = (email: string) => { const [user, host] = email.split('@'); return `${user.slice(0, 3)}${user.length > 3 ? '***' : ''}@${host}`; };
/** One mailbox per line: "email|mail password" (also ":", ";", tab, "----", space), or just the email.
 *  With OAuth: "email|password|refresh_token|client_id" — fields after the email are recognised by
 *  shape (a GUID = client id, a very long token = refresh token, the rest = the password), so the
 *  order of the last ones doesn't matter. The agent then reads TikTok's code with the token. */
export function parseMailLine(line: string): { email: string; mailPassword: string; refreshToken?: string; clientId?: string } {
  const text = line.trim();
  if (text.includes('|') && text.split('|').length > 2) {
    const [first, ...rest] = text.split('|').map(s => s.trim());
    const email = first.toLowerCase();
    if (!/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) fail('Email không hợp lệ');
    const out: { email: string; mailPassword: string; refreshToken?: string; clientId?: string } = { email, mailPassword: '' };
    for (const field of rest.filter(Boolean)) {
      if (!out.clientId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(field)) out.clientId = field.toLowerCase();
      else if (!out.refreshToken && field.length >= 80 && !/\s/.test(field)) out.refreshToken = field;
      else if (!out.mailPassword) out.mailPassword = field;
    }
    if (out.refreshToken && out.refreshToken.length > 4096) fail('Refresh token quá dài');
    return out;
  }
  const sep = text.match(/\||:|;|,|\t|-{2,}|\s/); // the first separator (an email has none of these)
  const email = (sep ? text.slice(0, sep.index) : text).toLowerCase();
  if (!/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) fail('Email không hợp lệ');
  return { email, mailPassword: sep ? text.slice(sep.index! + sep[0].length).trim() : '' };
}
/** "Đăng ký tài khoản": for each mailbox, create the account now (named after the email until
 *  TikTok shows the real @handle; a random TikTok password, stored encrypted like every account
 *  secret), optionally spread a proxy group over them, and open a registration window for each on
 *  the chosen Windows machine — the user picks the birthday, solves the CAPTCHA and presses
 *  "Sign up"; the agent fills the email/password and the emailed code. ≤ 20 mailboxes per call. */
export async function createRegistrations(owner: number, b: Record<string, unknown>) {
  const lines = typeof b.lines === 'string' ? b.lines.split(/\r?\n/).map(l => l.trim()).filter(Boolean) : [];
  if (!lines.length || lines.length > 20) fail('Dán từ 1 đến 20 email mỗi lần');
  const parsed = lines.map((line, i) => { try { return parseMailLine(line); } catch { return fail(`Dòng ${i + 1}: email không hợp lệ`); } });
  const emails = parsed.map(p => p.email);
  if (new Set(emails).size !== emails.length) fail('Danh sách có email trùng nhau');
  const groupId = b.groupId == null || b.groupId === '' ? null : id(b.groupId);
  if (groupId !== null) {
    const [g] = await db.select({ id: groups.id }).from(groups).where(and(eq(groups.id, groupId), eq(groups.ownerUserId, owner)));
    if (!g) fail('Không tìm thấy nhóm', 404);
  }
  const taken = await db.select({ username: accounts.username }).from(accounts)
    .where(and(eq(accounts.ownerUserId, owner), inArray(sql`lower(${accounts.username})`, emails)));
  if (taken.length) fail(`Đã có tài khoản: ${taken.map(t => t.username).slice(0, 3).join(', ')}`, 409);
  const rows = [];
  for (const p of parsed) rows.push({
    ownerUserId: owner, username: p.email, groupId, browserProxyMode: 'inherit',
    encEmail: await encrypt(p.email), encEmailPassword: p.mailPassword ? await encrypt(p.mailPassword) : null,
    // Mailbox OAuth (refresh token + client id): the agent reads TikTok's emailed code with it.
    encMailToken: p.refreshToken ? await encrypt(p.refreshToken) : null, mailClientId: p.refreshToken ? p.clientId ?? '9e5f94bc-e8a4-4e73-b8be-63364c29d753' : null, // the agent's default Outlook client
    encPassword: await encrypt(newTikTokPassword()), note: 'Đăng ký qua Social Manager',
  });
  const created: Array<{ id: number; username: string }> = [];
  for (let i = 0; i < rows.length; i += 8) created.push(...await db.insert(accounts).values(rows.slice(i, i + 8)).returning({ id: accounts.id, username: accounts.username }));
  const at = now();
  const regRows = created.map(a => ({ accountId: a.id, ownerUserId: owner, email: maskEmail(a.username), state: 'pending', createdAt: at }));
  for (let i = 0; i < regRows.length; i += 12) await db.insert(registrations).values(regRows.slice(i, i + 12));
  const ids = created.map(a => a.id);
  const proxyGroup = groupNameOf(b.proxyGroup);
  if (proxyGroup) await distributeProxies(owner, { groupName: proxyGroup, ids });
  // The accounts are saved either way; opening the windows may wait (machine offline → "Mở đăng ký" later).
  let opened: { results: Array<{ id: number; ok: boolean; error?: string }> } = { results: [] }, openError: string | undefined;
  if (b.deviceId) {
    try { opened = await queue(owner, { kind: 'register', ids, deviceId: b.deviceId }); }
    catch (e) { openError = e instanceof AuthError ? e.message : 'Không mở được phiên đăng ký'; }
  }
  return { ok: true, created: created.length, opened: opened.results.filter(r => r.ok).length, results: opened.results, openError };
}
/** The registrations, newest first, with their account's current name and window status. */
export async function listRegistrations(owner: number) {
  return db.select({ accountId: registrations.accountId, email: registrations.email, state: registrations.state, handle: registrations.handle,
    createdAt: registrations.createdAt, doneAt: registrations.doneAt, username: accounts.username, profileStatus: profiles.status })
    .from(registrations)
    .innerJoin(accounts, and(eq(accounts.id, registrations.accountId), eq(accounts.ownerUserId, owner)))
    .leftJoin(profiles, eq(profiles.accountId, registrations.accountId))
    .where(eq(registrations.ownerUserId, owner)).orderBy(desc(registrations.createdAt)).limit(200);
}
/** "Chia đều": give each selected account its own proxy from the group, as evenly as possible —
 *  every account goes to the group's proxy that has the fewest accounts at that moment (counting
 *  the accounts already on it), so the group stays balanced even across several runs. Disabled
 *  proxies are skipped. Applies from the next time a window opens. */
export async function distributeProxies(owner: number, b: Record<string, unknown>) {
  const groupName = groupNameOf(b.groupName) ?? fail('Chọn nhóm proxy');
  if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 500) fail('Chọn từ 1 đến 500 tài khoản');
  const targets = [...new Set(b.ids.map(id))];
  const pool = await db.select({ id: proxies.id, name: proxies.name }).from(proxies)
    .where(and(eq(proxies.ownerUserId, owner), eq(proxies.groupName, groupName), eq(proxies.enabled, 1))).orderBy(asc(proxies.name), asc(proxies.id));
  if (!pool.length) fail('Nhóm proxy này chưa có proxy nào đang bật', 409);
  // The selected accounts (owned by this user), in a stable order.
  const mine: Array<{ id: number; username: string }> = [];
  for (let i = 0; i < targets.length; i += 90) mine.push(...await db.select({ id: accounts.id, username: accounts.username }).from(accounts)
    .where(and(eq(accounts.ownerUserId, owner), inArray(accounts.id, targets.slice(i, i + 90)))));
  if (!mine.length) fail('Không tìm thấy tài khoản', 404);
  mine.sort((a, c) => a.username.localeCompare(c.username));
  // How many OTHER accounts already use each proxy of the pool (their own proxy).
  const load = new Map(pool.map(p => [p.id, 0]));
  const used = await db.select({ proxyId: accounts.browserProxyId, n: sql<number>`count(*)` }).from(accounts)
    .where(and(eq(accounts.ownerUserId, owner), eq(accounts.browserProxyMode, 'custom'), inArray(accounts.browserProxyId, pool.map(p => p.id))))
    .groupBy(accounts.browserProxyId);
  for (const u of used) if (u.proxyId !== null && load.has(u.proxyId)) load.set(u.proxyId, Number(u.n));
  // Selected accounts that are already on a pool proxy don't count against it (they get re-dealt).
  for (let i = 0; i < mine.length; i += 90) {
    const current = await db.select({ proxyId: accounts.browserProxyId }).from(accounts)
      .where(and(eq(accounts.ownerUserId, owner), eq(accounts.browserProxyMode, 'custom'), inArray(accounts.id, mine.slice(i, i + 90).map(a => a.id))));
    for (const c of current) if (c.proxyId !== null && load.has(c.proxyId)) load.set(c.proxyId, Math.max(0, load.get(c.proxyId)! - 1));
  }
  const order = new Map(pool.map((p, i) => [p.id, i]));
  const byProxy = new Map<number, number[]>();
  for (const a of mine) {
    const pick = pool.map(p => p.id).sort((x, y) => load.get(x)! - load.get(y)! || order.get(x)! - order.get(y)!)[0];
    load.set(pick, load.get(pick)! + 1);
    byProxy.set(pick, [...(byProxy.get(pick) ?? []), a.id]);
  }
  for (const [proxyId, list] of byProxy)
    for (let i = 0; i < list.length; i += 90)
      await db.update(accounts).set({ browserProxyMode: 'custom', browserProxyId: proxyId }).where(and(eq(accounts.ownerUserId, owner), inArray(accounts.id, list.slice(i, i + 90))));
  return { ok: true, assigned: mine.length, proxies: pool.length,
    split: pool.map(p => ({ id: p.id, name: p.name, accounts: byProxy.get(p.id)?.length ?? 0 })) };
}
export async function deleteProxy(owner: number, proxyId: number) {
  await proxyFor(owner, proxyId);
  const [a] = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.browserProxyId, proxyId)).limit(1);
  const [g] = await db.select({ id: groups.id }).from(groups).where(eq(groups.browserProxyId, proxyId)).limit(1);
  if (a || g) fail("Proxy đang được tài khoản hoặc nhóm sử dụng. Hãy bỏ gán trước.", 409);
  await db.delete(proxies).where(and(eq(proxies.id, proxyId), eq(proxies.ownerUserId, owner)));
  return { ok: true };
}
export function ids(value: unknown): number[] {
  if (!Array.isArray(value) || !value.length || value.length > 20) fail("Chọn từ 1 đến 20 tài khoản");
  return [...new Set(value.map(id))];
}
export async function assign(owner: number, b: Record<string, unknown>) {
  const proxyId = b.proxyId == null ? null : id(b.proxyId);
  if (proxyId) await proxyFor(owner, proxyId);
  if (b.groupId != null) {
    const groupId = id(b.groupId);
    const [g] = await db.select().from(groups).where(and(eq(groups.id, groupId), eq(groups.ownerUserId, owner)));
    if (!g) fail("Không tìm thấy nhóm", 404);
    await db.update(groups).set({ browserProxyId: proxyId }).where(and(eq(groups.id, groupId), eq(groups.ownerUserId, owner)));
  } else {
    const list = ids(b.ids); const mode = str(b.mode);
    if (!["inherit", "custom", "direct"].includes(mode) || (mode === "custom" && !proxyId)) fail("Chọn chế độ và proxy hợp lệ");
    for (const aid of list) await accountFor(owner, aid);
    await db.update(accounts).set({ browserProxyMode: mode, browserProxyId: mode === "custom" ? proxyId : null }).where(and(eq(accounts.ownerUserId, owner), inArray(accounts.id, list)));
  }
  return { ok: true };
}
export async function createPairing(owner: number) {
  await db.delete(pairings).where(lt(pairings.expiresAt, now()));
  const secret = token();
  await db.insert(pairings).values({ hash: await hash(secret), ownerUserId: owner, expiresAt: now() + 300 });
  return { code: secret, expiresAt: now() + 300 };
}
export async function enroll(b: Record<string, unknown>) {
  const secret = str(b.code, 64); if (!/^[a-f0-9]{64}$/.test(secret)) fail("Mã ghép nối không hợp lệ", 401);
  const name = str(b.name, 80); const version = str(b.version, 30);
  const [pair] = await db.update(pairings).set({ usedAt: now() }).where(and(eq(pairings.hash, await hash(secret)), isNull(pairings.usedAt), gt(pairings.expiresAt, now()))).returning();
  if (!pair) fail("Mã hết hạn hoặc đã sử dụng", 401);
  const [user] = await db.select().from(appUsers).where(eq(appUsers.id, pair.ownerUserId));
  if (!user?.isActive) fail("Tài khoản website không hoạt động", 401);
  const deviceId = uuid(); const secretToken = token();
  await db.insert(devices).values({ id: deviceId, ownerUserId: user.id, tokenHash: await hash(secretToken), name, version, lastSeenAt: now() });
  return { deviceId, token: secretToken, ownerId: user.id };
}
export async function loginDevice(b: Record<string, unknown>, address: string) {
  const username = str(b.username, 32);
  if (typeof b.password !== 'string' || !b.password || b.password.length > 200) fail('Sai tài khoản hoặc mật khẩu', 401);
  const name = str(b.name, 80), version = str(b.version, 30);
  const key = await hash('browser-login:' + address);
  await db.delete(browserLoginAttempts).where(lt(browserLoginAttempts.expiresAt, now()));
  const [attempt] = await db.insert(browserLoginAttempts).values({ key, attempts: 1, expiresAt: now() + 300 })
    .onConflictDoUpdate({ target: browserLoginAttempts.key, set: { attempts: sql`${browserLoginAttempts.attempts} + 1` } }).returning();
  if (attempt.attempts > 20) fail('Thử đăng nhập quá nhiều lần. Vui lòng đợi 5 phút.', 429);
  const user = await findUserByUsername(username);
  // Run the same password work for unknown users; never disclose account existence.
  const dummy = 'AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==';
  const correct = await verifyPassword(b.password, user?.passwordHash ?? dummy);
  if (!correct || !user?.isActive) fail('Sai tài khoản hoặc mật khẩu', 401);
  if (typeof b.deviceToken === 'string' && /^[a-f0-9]{64}$/.test(b.deviceToken)) {
    const [existing] = await db.select().from(devices).where(and(eq(devices.tokenHash, await hash(b.deviceToken)), eq(devices.ownerUserId, user.id), eq(devices.revoked, 0)));
    if (existing) {
      await db.update(devices).set({ name, version, lastSeenAt: now() }).where(eq(devices.id, existing.id));
      return { deviceId: existing.id, token: b.deviceToken, ownerId: user.id };
    }
  }
  const deviceId = uuid(), secretToken = token();
  await db.insert(devices).values({ id: deviceId, ownerUserId: user.id, tokenHash: await hash(secretToken), name, version, lastSeenAt: now() });
  return { deviceId, token: secretToken, ownerId: user.id };
}
export async function authenticateDevice(req: Request) {
  const bearer = req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!bearer) fail("Thiếu token thiết bị", 401);
  const [device] = await db.select().from(devices).where(and(eq(devices.tokenHash, await hash(bearer)), eq(devices.revoked, 0)));
  if (!device) fail("Thiết bị đã bị thu hồi", 401);
  const [user] = await db.select().from(appUsers).where(eq(appUsers.id, device.ownerUserId));
  if (!user?.isActive) fail("Tài khoản không hoạt động", 401);
  return device;
}
type Device = typeof devices.$inferSelect;
export async function revokeDevice(owner: number, deviceId: string) {
  await db.update(devices).set({ revoked: 1 }).where(and(eq(devices.id, deviceId), eq(devices.ownerUserId, owner)));
  await db.update(jobs).set({ state: "cancelled" }).where(and(eq(jobs.deviceId, deviceId), eq(jobs.ownerUserId, owner), inArray(jobs.state, active)));
  return { ok: true };
}
export async function queue(owner: number, b: Record<string, unknown>) {
  await expireJobs(owner);
  const deviceId = str(b.deviceId, 40); const kind = str(b.kind);
  const [device] = await db.select().from(devices).where(and(eq(devices.id, deviceId), eq(devices.ownerUserId, owner), eq(devices.revoked, 0)));
  if (!device || device.lastSeenAt < now() - 60) fail("Máy Windows chưa kết nối hoặc đang offline", 409);
  if (!["open", "close", "check_proxy", 'post', 'preview', 'hide', 'feed', 'register', 'rename', 'password', 'rewards'].includes(kind)) fail("Lệnh không hợp lệ");
  // Not released: the agent's password change has never been run against TikTok yet.
  if (kind === 'password') fail('Đổi mật khẩu TikTok chưa được phát hành', 409);
  // "Đổi mật khẩu": one common new password for all, or a random one per account (default).
  const commonPassword = typeof b.newPassword === 'string' && b.newPassword ? b.newPassword : null;
  if (kind === 'password' && commonPassword !== null && !validTikTokPassword(commonPassword)) fail('Mật khẩu mới cần 8–20 ký tự, có chữ, số và ký tự đặc biệt');
  const mailOf = kind === 'password' ? new Map((await db.select({ id: accounts.id, encEmail: accounts.encEmail }).from(accounts).where(and(eq(accounts.ownerUserId, owner), inArray(accounts.id, ids(b.ids))))).map(a => [a.id, a.encEmail])) : new Map<number, string | null>();
  if (kind === 'rewards' && !atLeast(device.version, [1, 0, 35])) fail('Cập nhật chương trình Windows lên 1.0.35 để kiểm tra Creator Rewards', 409);
  if (kind === 'rename' && !atLeast(device.version, [1, 0, 34])) fail('Cập nhật chương trình Windows lên 1.0.34 để đổi username', 409);
  // Several features run in one go are queued in order (open first, then each feature): `order` spaces them.
  const order = Math.min(20, Math.max(0, Math.floor(Number(b.order) || 0)));
  const renameTo = isRecord(b.renameTo) ? b.renameTo : {};
  if (kind === 'register' && !atLeast(device.version, [1, 0, 30])) fail('Cập nhật chương trình Windows lên 1.0.30 để đăng ký tài khoản', 409);
  if (kind === 'hide' && !atLeast(device.version, [1, 0, 4])) fail('Cập nhật chương trình Windows lên 1.0.4 để dùng Ẩn bài', 409);
  if (kind === 'feed' && !atLeast(device.version, [1, 0, 12])) fail('Cập nhật chương trình Windows lên 1.0.12 để dùng Lướt feed', 409);
  const version = device.version.split('.').map(Number);
  if (['post', 'preview'].includes(kind) && (!/^\d+\.\d+\.\d+$/.test(device.version) || version[0] < 1 || (version[0] === 1 && version[1] === 0 && version[2] < 4))) fail('Cập nhật chương trình Windows lên 1.0.4 để xem trước và đăng bài', 409);
  // Posting opens each account's own browser profile by itself (saved login, or it logs in).
  if (kind === 'post' && !atLeast(device.version, [1, 0, 21])) fail('Cập nhật chương trình Windows lên 1.0.21 để đăng bài (giữ cửa sổ, đăng tiếp trong cùng cửa sổ)', 409);
  // A saved scenario: one shared folder split across the selected accounts (each video once).
  const scenario = kind === 'post' && b.scenarioId != null
    ? (await db.select().from(postScenarios).where(and(eq(postScenarios.id, id(b.scenarioId)), eq(postScenarios.ownerUserId, owner))))[0] ?? fail('Không tìm thấy kịch bản', 404)
    : null;
  const targets = kind === "check_proxy" ? [id(b.proxyId)] : ids(b.ids);
  // "Chọn file": exact files per account. An older agent ignores them and would post other videos.
  const picked = kind === 'post' ? pickedFiles(b.files, targets) : null;
  if (picked && !scenario) fail('Chọn kịch bản đăng');
  if (picked && !atLeast(device.version, PICK_FILES_VERSION)) fail(PICK_FILES_UPDATE, 409);
  // Files already promised to a post that has not finished yet.
  const promised = new Set<string>();
  if (picked) for (const j of await db.select({ payload: jobs.payload }).from(jobs).where(and(eq(jobs.deviceId, deviceId), eq(jobs.kind, 'post'), inArray(jobs.state, active)))) {
    const waiting = JSON.parse(j.payload ?? '{}') as { folder?: string; files?: string[] };
    if (waiting.files && waiting.folder?.toLowerCase() === scenario!.folder.toLowerCase()) for (const f of waiting.files) promised.add(f.toLowerCase());
  }
  const outstanding = await db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.deviceId, deviceId), inArray(jobs.state, pending)));
  if (outstanding.length + targets.length > 40) fail("Hàng đợi đầy. Hãy đợi hoặc hủy lệnh cũ.", 409);
  const result: Array<{ id: number; ok: boolean; error?: string }> = [];
  // Free-plan Workers get ~10 ms CPU per request and each D1 query costs ~1 ms, so load what every
  // target needs in a handful of batched queries (not ~6 per account), decide in memory, and
  // insert the jobs together at the end.
  const accountRows = kind === "check_proxy" || !targets.length ? [] : await db.select({ id: accounts.id, groupId: accounts.groupId, browserProxyMode: accounts.browserProxyMode, browserProxyId: accounts.browserProxyId, username: accounts.username })
    .from(accounts).where(and(eq(accounts.ownerUserId, owner), inArray(accounts.id, targets)));
  const accountById = new Map(accountRows.map(a => [a.id, a]));
  const groupIds = [...new Set(accountRows.filter(a => a.browserProxyMode === "inherit" && a.groupId !== null).map(a => a.groupId!))];
  const accountIds = accountRows.map(a => a.id);
  const [groupRows, profileRows, activeRows, postingRows] = await Promise.all([
    groupIds.length ? db.select({ id: groups.id, proxyId: groups.browserProxyId }).from(groups).where(and(eq(groups.ownerUserId, owner), inArray(groups.id, groupIds))) : Promise.resolve([]),
    accountIds.length ? db.select().from(profiles).where(inArray(profiles.accountId, accountIds)) : Promise.resolve([]),
    accountIds.length ? db.select({ accountId: jobs.accountId, kind: jobs.kind, ownerUserId: jobs.ownerUserId }).from(jobs).where(and(inArray(jobs.accountId, accountIds), inArray(jobs.state, active))) : Promise.resolve([]),
    (kind === 'post' || kind === 'preview') && !scenario && accountIds.length ? db.select().from(browserPosting).where(and(eq(browserPosting.ownerUserId, owner), eq(browserPosting.deviceId, deviceId), inArray(browserPosting.accountId, accountIds))) : Promise.resolve([]),
  ]);
  const groupProxy = new Map(groupRows.map(g => [g.id, g.proxyId]));
  const proxyIds = [...new Set([
    ...(kind === "check_proxy" ? targets : []),
    ...accountRows.map(a => a.browserProxyMode === "custom" ? a.browserProxyId : a.browserProxyMode === "inherit" && a.groupId !== null ? groupProxy.get(a.groupId) ?? null : null),
  ].filter((v): v is number => typeof v === "number"))];
  const proxyRows = proxyIds.length ? await db.select().from(proxies).where(and(eq(proxies.ownerUserId, owner), inArray(proxies.id, proxyIds))) : [];
  const proxyById = new Map(proxyRows.map(p => [p.id, p]));
  const profileByAccount = new Map(profileRows.map(p => [p.accountId, p]));
  const busy = (aid: number, k: string, mine = true) => activeRows.some(j => j.accountId === aid && j.kind === k && (!mine || j.ownerUserId === owner));
  const postingByAccount = new Map(postingRows.map(s => [s.accountId, s]));
  const inserts: Array<typeof jobs.$inferInsert> = [];
  for (const target of targets) {
    try {
      const a = kind !== "check_proxy" ? accountById.get(target) ?? fail("Không tìm thấy tài khoản", 404) : null;
      const config = a ? resolveConfig(a, g => groupProxy.has(g) ? groupProxy.get(g) : undefined, pid => proxyById.get(pid)) : null;
      const p = kind === "check_proxy" ? proxyById.get(target) ?? fail("Không tìm thấy proxy", 404) : config?.proxy;
      if (kind !== "close" && p && !p.enabled) fail("Proxy đã bị vô hiệu hóa", 409);
      const profile = config ? profileByAccount.get(target) : undefined;
      if (kind !== 'preview' && profile && profile.ownerUserId === owner && profile.deviceId !== deviceId && profile.status !== "revoked") fail("Hồ sơ nằm trên máy khác. Dùng Tạo hồ sơ trên máy khác trước.", 409);
      if (kind === "close" && (!profile || profile.ownerUserId !== owner)) fail("Chưa có hồ sơ", 409);
      if (kind === 'open' && (busy(target, 'open') || inserts.some(j => j.accountId === target))) { result.push({ id: target, ok: true }); continue; }
      if (kind === 'register' && (busy(target, 'open', false) || busy(target, 'register', false))) fail('Tài khoản đang mở trình duyệt', 409);
      if (kind === 'hide' && busy(target, 'hide')) fail('Tài khoản đang ẩn bài', 409);
      if (kind === 'rewards' && busy(target, 'rewards')) fail('Tài khoản đang kiểm tra Creator Rewards', 409);
      const jobId = uuid();
      let payload: string | null = null;
      if (kind === 'password') {
        // The reset form mails a code: the account needs its email saved (and a way to read it).
        if (!mailOf.get(target)) fail('Tài khoản chưa lưu email — cần email để TikTok gửi mã đổi mật khẩu', 409);
        if (busy(target, 'password')) fail('Tài khoản đang đổi mật khẩu', 409);
        // Encrypted right away; it replaces the saved password only once TikTok confirms the change.
        payload = JSON.stringify({ newPassword: await encrypt(commonPassword ?? newTikTokPassword()) });
      }
      if (kind === 'rename') {
        // The new username for this account (the web maps one per selected account).
        const name = typeof renameTo[String(target)] === 'string' ? String(renameTo[String(target)]).trim().replace(/^@/, '') : '';
        if (!/^[A-Za-z0-9._]{2,24}$/.test(name) || /^\.|\.$/.test(name)) fail('Username mới không hợp lệ (2–24 ký tự: chữ, số, _ và .)');
        if (busy(target, 'rename')) fail('Tài khoản đang đổi username', 409);
        payload = JSON.stringify({ rename: name });
      }
      if (kind === 'feed') {
        if (busy(target, 'feed')) fail('Tài khoản đang lướt feed', 409);
        const durationMs = Math.min(60 * 60 * 1000, Math.max(30 * 1000, Number(b.durationMs) || 5 * 60 * 1000));
        const likeRate = Math.min(0.6, Math.max(0, Number(b.likeRate) ?? 0.15));
        payload = JSON.stringify({ durationMs, likeRate });
      }
      if (kind === 'post' || kind === 'preview') {
        // No need to open the window first: the post job reuses an open window or opens the profile.
        const settings = scenario ? { folder: scenario.folder, caption: scenario.caption } : postingByAccount.get(target) ?? fail('Chưa gán thư mục trên máy này', 409);
        // A post while this account is already posting is not refused: it waits its turn and then
        // continues in the same window (sync hands one job per account at a time).
        if ((kind === 'preview' && busy(target, kind, false)) || inserts.some(j => j.accountId === target && j.kind === kind)) fail('Tài khoản đang có lệnh đăng bài', 409);
        payload = JSON.stringify({ folder: settings.folder, caption: settings.caption });
        if (kind === 'post') {
          // Post the next unused video(s) in the folder: `perAccount` of them per account. Post now,
          // or schedule (a specific time, or random minutes inside a daily window), and optionally
          // delete each file after it succeeds. scheduleAts holds one time per post (null = now).
          const deleteAfter = scenario ? scenario.deleteAfter === 1 : b.deleteAfter === true;
          const files = picked?.get(target);
          const clash = files?.find(f => promised.has(f.toLowerCase()));
          if (clash) fail(`File "${clash}" đang chờ đăng ở lệnh khác`, 409);
          const count = files ? files.length : Math.min(10, Math.max(1, Math.floor(Number(scenario ? scenario.perAccount : b.perAccount) || 1)));
          const mode = scenario ? scenario.timeMode : typeof b.scheduleMode === 'string' ? b.scheduleMode : 'now';
          const accountOffset = result.length * 60; // stagger accounts 1 phút
          const scheduleAts: Array<number | null> = [];
          const dayEpoch = Math.floor(Number(b.dayEpoch)); // the browser's local midnight today
          if (scenario && mode === 'time') {
            // A fixed time of day: the next one at least 5 minutes away (today, else tomorrow).
            if (!Number.isFinite(dayEpoch)) fail('Thiếu ngày đăng', 400);
            let at = dayEpoch + (scenario.atMin ?? 0) * 60;
            if (at < now() + 300) at += 86400;
            for (let i = 0; i < count; i++) scheduleAts.push(at + accountOffset + i * 600); // mỗi bài cách nhau 10 phút
          } else if (scenario && mode === 'window') {
            // Random minutes inside the daily window, spread evenly: what is left of today's window,
            // or tomorrow's if today's is (nearly) over.
            if (!Number.isFinite(dayEpoch)) fail('Thiếu ngày đăng', 400);
            const s = scenario.startMin ?? 0, e2 = scenario.endMin ?? 1440;
            let day = dayEpoch, from = Math.max(s, Math.ceil((now() + 600 - day) / 60));
            if (from >= e2 - 5) { day += 86400; from = s; }
            const slot = (e2 - from) / count;
            for (let i = 0; i < count; i++) scheduleAts.push(day + Math.round((from + i * slot + Math.random() * slot) * 60));
          } else if (mode === 'at') {
            const at = Math.floor(Number(b.scheduleAt));
            if (!Number.isFinite(at) || at < now() + 300) fail('Giờ lên lịch phải sau hiện tại ít nhất 5 phút', 400);
            for (let i = 0; i < count; i++) scheduleAts.push(at + accountOffset + i * 600); // mỗi bài cách nhau 10 phút
          } else if (mode === 'window') {
            const s = Math.floor(Number(b.startMin)), e2 = Math.floor(Number(b.endMin));
            if (!Number.isFinite(dayEpoch) || !(s >= 0 && e2 <= 1440 && s < e2)) fail('Khung giờ không hợp lệ', 400);
            const slot = (e2 - s) / count; // spread the posts evenly across the window, with jitter
            for (let i = 0; i < count; i++) {
              let when = dayEpoch + Math.round((s + i * slot + Math.random() * slot) * 60);
              if (when < now() + 300) when = now() + 600 + i * 600;
              scheduleAts.push(when);
            }
          } else for (let i = 0; i < count; i++) scheduleAts.push(null); // đăng ngay, lần lượt
          if (Math.max(...scheduleAts.map(t => t ?? 0)) > now() + 10 * 86400) fail('TikTok chỉ cho lên lịch trước tối đa ~10 ngày', 400);
          const scheduled = scheduleAts.some(t => t !== null);
          if ((scheduled || deleteAfter) && !atLeast(device.version, [1, 0, 13])) fail('Cập nhật chương trình Windows lên 1.0.13 để lên lịch / xóa file', 409);
          if (count > 1 && !atLeast(device.version, [1, 0, 14])) fail('Cập nhật chương trình Windows lên 1.0.14 để đăng nhiều bài mỗi tài khoản', 409);
          // shared: the scenario's folder is one pool for every account (agent keeps one ledger per folder).
          payload = JSON.stringify({ folder: settings.folder, caption: settings.caption, scheduleAt: scheduleAts[0], scheduleAts, deleteAfter, shared: !!scenario, ...(files ? { files } : {}) });
        }
      }
      // "Đóng khi xong": once this task ends and the account has nothing else queued, sync closes its window.
      if (b.closeWhenDone === true && ['post', 'hide', 'feed', 'rename', 'password', 'rewards'].includes(kind)) payload = JSON.stringify({ ...(payload ? JSON.parse(payload) : {}), closeWhenDone: true });
      // Posting keeps the account's window open afterwards: when nothing of this account is active
      // yet, first queue an `open` (marked auto) that owns the window; the post then works in it and
      // the window stays when the post ends. Auto windows are closed only when another account
      // needs the slot (sync). Posts may wait a while behind others, so they live 6 h in the queue.
      const accountIdle = config && !['open', 'hide', 'feed', 'post', 'rename', 'register', 'password', 'rewards'].some(k => busy(target, k, false));
      if (kind === 'post' && accountIdle) {
        inserts.push({ id: uuid(), ownerUserId: owner, deviceId, kind: 'open', accountId: target, proxyId: p?.id ?? null,
          payload: JSON.stringify({ auto: true }), configKey: config!.key, autofill: b.autofill === false ? 0 : 1, createdAt: now(), expiresAt: now() + POST_TTL });
      }
      inserts.push({ id: jobId, ownerUserId: owner, deviceId, kind, accountId: config ? target : null, proxyId: p?.id ?? null,
        payload, configKey: config?.key ?? String(p?.revision), autofill: b.autofill === false ? 0 : 1,
        createdAt: now() + order * 2 + (kind === 'post' && accountIdle ? 1 : 0), // after its `open` (and earlier features of the same run)
        expiresAt: now() + (kind === 'post' || kind === 'register' || kind === 'rewards' ? POST_TTL : ['open', 'hide', 'feed', 'rename', 'password', 'rewards'].includes(kind) ? 3600 : 600) }); // these may wait for a free window
      result.push({ id: target, ok: true });
    } catch (e) { result.push({ id: target, ok: false, error: e instanceof AuthError ? e.message : "Đã có lệnh/phiên đang chạy cho tài khoản này" }); }
  }
  // D1 allows 100 bound parameters per statement; a job row binds 11 → 8 rows per INSERT. If a batch
  // breaks a rule (e.g. two clicks racing for one account's window), insert its rows one by one so
  // only that account reports the problem.
  for (let i = 0; i < inserts.length; i += 8) {
    const chunk = inserts.slice(i, i + 8);
    try { await db.insert(jobs).values(chunk); }
    catch {
      for (const row of chunk) {
        try { await db.insert(jobs).values(row); }
        catch {
          const r = result.find(x => x.id === row.accountId && x.ok);
          if (r) { r.ok = false; r.error = "Đã có lệnh/phiên đang chạy cho tài khoản này"; }
        }
      }
    }
  }
  return { results: result };
}
export async function cancel(owner: number, jobId: string) {
  await db.update(jobs).set({ state: "cancelled" }).where(and(eq(jobs.id, jobId), eq(jobs.ownerUserId, owner), inArray(jobs.state, pending)));
  return { ok: true };
}
export async function relocate(owner: number, b: Record<string, unknown>) {
  const aid = id(b.accountId); await accountFor(owner, aid);
  const [p] = await db.select().from(profiles).where(and(eq(profiles.accountId, aid), eq(profiles.ownerUserId, owner)));
  if (!p) return { ok: true };
  const [old] = await db.select().from(devices).where(eq(devices.id, p.deviceId));
  if (!["closed", "error", "interrupted", "revoked"].includes(p.status) && old && old.lastSeenAt > now() - 90) fail("Đóng trình duyệt trên máy cũ trước", 409);
  if (b.confirmStopped !== true) fail("Cần xác nhận đã dừng trình duyệt trên máy cũ");
  await db.update(jobs).set({ state: "cancelled" }).where(and(eq(jobs.accountId, aid), eq(jobs.ownerUserId, owner), inArray(jobs.state, active)));
  await db.update(profiles).set({ status: "revoked", jobId: null }).where(and(eq(profiles.accountId, aid), eq(profiles.ownerUserId, owner)));
  return { ok: true };
}
async function allowedProfiles(device: Device) {
  return db.select({ id: profiles.id, accountId: profiles.accountId, jobId: profiles.jobId }).from(profiles)
    .innerJoin(accounts, and(eq(accounts.id, profiles.accountId), eq(accounts.ownerUserId, device.ownerUserId)))
    // Device + account on the job side too: the database then starts from this machine's few running
    // jobs (index) instead of reading every profile — this runs every few seconds per machine.
    .innerJoin(jobs, and(eq(jobs.id, profiles.jobId), eq(jobs.accountId, profiles.accountId), eq(jobs.deviceId, device.id), eq(jobs.state, "running")))
    .where(and(eq(profiles.deviceId, device.id), eq(profiles.ownerUserId, device.ownerUserId)));
}
export async function sync(device: Device, b: Record<string, unknown>) {
  const runId = str(b.runId, 40);
  if (device.runId && device.runId !== runId) {
    await db.update(jobs).set({ state: "error", error: "INTERRUPTED" }).where(and(eq(jobs.deviceId, device.id), inArray(jobs.state, ["claimed", "running"])));
    await db.update(profiles).set({ status: "interrupted", updatedAt: now() }).where(and(eq(profiles.deviceId, device.id), eq(profiles.ownerUserId, device.ownerUserId), inArray(profiles.status, ['starting', 'open', 'needs_verification', 'unverified', 'logged_in', 'wrong_account'])));
  }
  const version = typeof b.version === 'string' && /^\d+\.\d+\.\d+$/.test(b.version) ? b.version.slice(0, 30) : device.version;
  await db.update(devices).set({ lastSeenAt: now(), runId, version }).where(eq(devices.id, device.id));
  await expireJobs(device.ownerUserId);
  const reports = (Array.isArray(b.reports) ? b.reports.slice(0, 25) : []).filter(isRecord);
  // The agent re-reports every open window on every sync. Load the reported jobs and their
  // profiles in two queries (not one per report) and skip writes that change nothing — Free-plan
  // Workers get ~10 ms CPU per request and each D1 query costs ~1 ms.
  const reportIds = [...new Set(reports.map(r => String(r.jobId)))];
  const jobRows = reportIds.length ? await db.select().from(jobs).where(and(inArray(jobs.id, reportIds), eq(jobs.deviceId, device.id), eq(jobs.ownerUserId, device.ownerUserId), eq(jobs.state, "running"))) : [];
  const jobById = new Map(jobRows.map(j => [j.id, j]));
  const profileAccountIds = [...new Set(jobRows.map(j => j.accountId).filter((v): v is number => v !== null))];
  const profileRows = profileAccountIds.length ? await db.select({ accountId: profiles.accountId, id: profiles.id, jobId: profiles.jobId, status: profiles.status, loggedInAt: profiles.loggedInAt }).from(profiles)
    .where(and(inArray(profiles.accountId, profileAccountIds), eq(profiles.ownerUserId, device.ownerUserId))) : [];
  const profileByAccount = new Map(profileRows.map(p => [p.accountId, p]));
  /** A status report that would not change the stored profile needs no write (a signed-in
   *  profile without its saved-login stamp still gets one). */
  const unchanged = (job: typeof jobRows[number], status: string, profileId: unknown) => {
    const p = profileByAccount.get(job.accountId!);
    return !!p && p.status === status && p.jobId === job.id && p.id === String(profileId) && (status !== 'logged_in' || !!p.loggedInAt);
  };
  const remember = (job: typeof jobRows[number], status: string) => { const p = profileByAccount.get(job.accountId!); if (p && p.jobId === job.id) { p.status = status; if (status === 'logged_in') p.loggedInAt = now(); } };
  /** Profile update for a reported window status: signing in stamps the saved login (green icon);
   *  the profile showing another account means this profile's saved login is not this account's. */
  const statusPatch = (status: string) => ({ status, updatedAt: now(), ...(status === 'logged_in' ? { loggedInAt: now() } : status === 'wrong_account' ? { loggedInAt: null } : {}) });
  const finished = new Set<string>(); // jobs ended earlier in this batch: later reports for them are ignored (as before)
  for (const r of reports) {
    const job = jobById.get(String(r.jobId));
    if (!job || finished.has(job.id)) continue;
    // A task that waited for the account's window only knows "no window": when the `open` job that
    // owned that window failed, its reason (proxy, wrong password…) is the one to show.
    if (r.done === true && job.accountId && NO_WINDOW_ERRORS.includes(String(r.error))) {
      const [opening] = await db.select({ error: jobs.error }).from(profiles).innerJoin(jobs, eq(jobs.id, profiles.jobId))
        .where(and(eq(profiles.accountId, job.accountId), eq(profiles.ownerUserId, device.ownerUserId), eq(jobs.kind, 'open'), eq(jobs.state, 'error')));
      if (opening?.error) r.error = opening.error;
    }
    // Where the window's login / sign-up is (agent 1.0.33+): kept on the job for the web.
    if (isRecord(r.step) && typeof r.step.name === 'string' && /^[a-z_]{2,20}$/.test(r.step.name)) {
      const detail = typeof r.step.detail === 'string' ? r.step.detail.slice(0, 120) : undefined;
      await db.update(jobs).set({ step: JSON.stringify({ name: r.step.name, ...(detail ? { detail } : {}), at: now() }) }).where(eq(jobs.id, job.id));
      continue;
    }
    // The real @handle seen after the agent logged in with this account's own credentials (the
    // saved username was a stale handle TikTok no longer knows) → correct the account's username,
    // unless another account of this owner already uses it.
    if (job.accountId && typeof r.handle === 'string') {
      const handle = r.handle.trim().replace(/^@/, '');
      if (/^[A-Za-z0-9._]{2,24}$/.test(handle)) {
        const [taken] = await db.select({ id: accounts.id }).from(accounts)
          .where(and(eq(accounts.ownerUserId, device.ownerUserId), sql`lower(${accounts.username}) = ${handle.toLowerCase()}`, sql`${accounts.id} <> ${job.accountId}`)).limit(1);
        if (!taken) await db.update(accounts).set({ username: handle, updatedAt: new Date() })
          .where(and(eq(accounts.id, job.accountId), eq(accounts.ownerUserId, device.ownerUserId))).catch(() => {});
        // A registration window: TikTok now shows the new account's @handle — registered.
        if (job.kind === 'register') await db.update(registrations).set({ state: 'done', handle, doneAt: now() })
          .where(and(eq(registrations.accountId, job.accountId), eq(registrations.ownerUserId, device.ownerUserId)));
      }
      continue;
    }
    // How the login went when the agent opened this profile. Anything but signed-in means the
    // profile has no usable saved login (an expired session it could not renew) → no green icon.
    if (job.accountId && typeof r.login === 'string') {
      if (!['logged_in', 'submitted'].includes(r.login)) {
        await db.update(profiles).set({ loggedInAt: null }).where(and(eq(profiles.accountId, job.accountId), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId)));
        const p = profileByAccount.get(job.accountId); if (p && p.jobId === job.id) p.loggedInAt = null;
      }
      continue;
    }
    // Secrets captured during login (mailbox OAuth token, enabled-2FA key) → store on the account, encrypted.
    if (job.accountId && (isRecord(r.mail) || typeof r.twofaSecret === 'string')) {
      const patch: Record<string, unknown> = {};
      if (isRecord(r.mail) && typeof r.mail.refreshToken === 'string' && r.mail.refreshToken) {
        patch.encMailToken = await encrypt(String(r.mail.refreshToken).slice(0, 4096));
        if (typeof r.mail.clientId === 'string' && r.mail.clientId) patch.mailClientId = String(r.mail.clientId).slice(0, 100);
      }
      if (typeof r.twofaSecret === 'string' && /^[A-Za-z2-7 =-]{16,128}$/.test(r.twofaSecret.trim())) patch.enc2fa = await encrypt(r.twofaSecret.trim());
      if (Object.keys(patch).length) await db.update(accounts).set(patch).where(and(eq(accounts.id, job.accountId), eq(accounts.ownerUserId, device.ownerUserId)));
      continue;
    }
    if (job.kind === 'preview') {
      if (r.done === true) {
        const files = previewFiles(r.files);
        await db.update(jobs).set({ state: files.length ? 'done' : 'error', result: JSON.stringify(files), error: files.length ? null : code(r.error ?? 'FOLDER_EMPTY') }).where(eq(jobs.id, job.id));
        finished.add(job.id);
      }
    } else if (job.kind === 'list_files') {
      // The folder's videos arrive in parts; one sent again after a lost answer is not added twice.
      const list: FolderListing = job.result ? JSON.parse(job.result) : { parts: 0, files: [], total: 0, used: 0 };
      if (Array.isArray(r.files) && r.part === list.parts) {
        const next = { parts: list.parts + 1, files: [...list.files, ...cleanFolderFiles(r.files)].slice(0, 1000), total: Math.max(0, Math.floor(Number(r.total) || 0)), used: Math.max(0, Math.floor(Number(r.used) || 0)) };
        await db.update(jobs).set({ result: JSON.stringify(next) }).where(eq(jobs.id, job.id));
      }
      if (r.done === true) {
        await db.update(jobs).set({ state: r.error ? 'error' : 'done', error: r.error ? code(r.error) : null }).where(eq(jobs.id, job.id));
        finished.add(job.id);
      }
    } else if (job.kind === "check_proxy") {
      if (r.done === true) {
        const ip = typeof r.ip === "string" && /^[0-9a-fA-F.:]{3,45}$/.test(r.ip) ? r.ip : null;
        await db.insert(checks).values({ jobId: job.id, ownerUserId: device.ownerUserId, deviceId: device.id, proxyId: job.proxyId!, revision: Number(job.configKey), ip, latency: Number.isFinite(r.latency) ? Math.max(0, Math.min(60000, Number(r.latency))) : null, error: ip ? null : code(r.error), checkedAt: now() }).onConflictDoNothing();
        await db.update(jobs).set({ state: ip ? "done" : "error", error: ip ? null : code(r.error) }).where(eq(jobs.id, job.id));
        finished.add(job.id);
      }
    } else if (job.kind === 'feed') {
      const status = typeof r.status === "string" && statuses.includes(r.status) ? r.status : null;
      if (status && !unchanged(job, status, r.profileId)) { await db.update(profiles).set(statusPatch(status)).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId), eq(profiles.id, String(r.profileId)))); remember(job, status); }
      const progress = feedProgress(r.feed);
      if (progress) await db.update(jobs).set({ result: JSON.stringify(progress) }).where(eq(jobs.id, job.id));
      if (r.done === true) {
        await db.update(jobs).set({ state: r.error ? "error" : "done", error: r.error ? code(r.error) : null }).where(eq(jobs.id, job.id));
        await db.update(profiles).set({ status: "closed", updatedAt: now() }).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId)));
        finished.add(job.id);
      }
      else if (status && ["closed", "error", "interrupted"].includes(status)) { await db.update(jobs).set({ state: "error", error: status === "closed" ? "CLOSED" : code(r.error) }).where(eq(jobs.id, job.id)); finished.add(job.id); }
    } else if (job.kind === 'hide') {
      // Window status (only when this job opened the profile) …
      const status = typeof r.status === "string" && statuses.includes(r.status) ? r.status : null;
      if (status && !unchanged(job, status, r.profileId)) { await db.update(profiles).set(statusPatch(status)).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId), eq(profiles.id, String(r.profileId)))); remember(job, status); }
      // … Studio progress …
      const progress = hideProgress(r.hide);
      if (progress) await db.update(jobs).set({ result: JSON.stringify(progress) }).where(eq(jobs.id, job.id));
      // … and the outcome. A window closed before the run finished is an interruption.
      if (r.done === true) {
        await db.update(jobs).set({ state: r.error ? "error" : "done", error: r.error ? code(r.error) : null }).where(eq(jobs.id, job.id));
        // A window this job opened is closed by the agent once the job ends (it is no longer allowed).
        await db.update(profiles).set({ status: "closed", updatedAt: now() }).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId)));
        finished.add(job.id);
      }
      else if (status && ["closed", "error", "interrupted"].includes(status)) { await db.update(jobs).set({ state: "error", error: status === "closed" ? "CLOSED" : code(r.error) }).where(eq(jobs.id, job.id)); finished.add(job.id); }
    } else if (job.kind === 'password') {
      // "Đổi mật khẩu": the saved password changes only when TikTok confirmed it (the old one goes to
      // the history). "Submitted, not confirmed" keeps the old one but puts the new one in the
      // history too, so it can be tried.
      const status = typeof r.status === "string" && statuses.includes(r.status) ? r.status : null;
      if (status && !unchanged(job, status, r.profileId)) { await db.update(profiles).set(statusPatch(status)).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId), eq(profiles.id, String(r.profileId)))); remember(job, status); }
      if (r.done === true) {
        const pending = String(JSON.parse(job.payload ?? '{}').newPassword ?? '') || null;
        const [acct] = await db.select({ encPassword: accounts.encPassword, history: accounts.passwordHistory }).from(accounts).where(and(eq(accounts.id, job.accountId!), eq(accounts.ownerUserId, device.ownerUserId)));
        const ok = !r.error && !!pending;
        if (acct && pending && (ok || r.error === 'PASSWORD_UNKNOWN')) {
          await db.update(accounts).set(ok
            ? { encPassword: pending, passwordHistory: pushPasswordHistory(acct.history, acct.encPassword), updatedAt: new Date() }
            : { passwordHistory: pushPasswordHistory(acct.history, pending), updatedAt: new Date() })
            .where(and(eq(accounts.id, job.accountId!), eq(accounts.ownerUserId, device.ownerUserId)));
        }
        await db.update(jobs).set({ state: r.error ? "error" : "done", error: r.error ? code(r.error) : null, payload: null, result: JSON.stringify({ changed: ok }) }).where(eq(jobs.id, job.id));
        await db.update(profiles).set({ status: "closed", updatedAt: now() }).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId)));
        finished.add(job.id);
      }
      else if (status && ["closed", "error", "interrupted"].includes(status)) { await db.update(jobs).set({ state: "error", error: status === "closed" ? "CLOSED" : code(r.error), payload: null }).where(eq(jobs.id, job.id)); finished.add(job.id); }
    } else if (job.kind === 'rewards') {
      // "Kiểm tra Creator Rewards": window status (when this job opened it) and what TikTok Studio
      // showed, kept on the account. A failed check leaves the last known state as it was.
      const status = typeof r.status === "string" && statuses.includes(r.status) ? r.status : null;
      if (status && !unchanged(job, status, r.profileId)) { await db.update(profiles).set(statusPatch(status)).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId), eq(profiles.id, String(r.profileId)))); remember(job, status); }
      if (r.done === true) {
        const found = r.error ? null : cleanRewards(r.rewards);
        if (found) await db.update(accounts).set({ rewardsStatus: found.status, rewardsDetail: JSON.stringify(found.detail), rewardsCheckedAt: now() })
          .where(and(eq(accounts.id, job.accountId!), eq(accounts.ownerUserId, device.ownerUserId)));
        await db.update(jobs).set(found ? { state: "done", error: null, result: JSON.stringify({ status: found.status, ...found.detail }) } : { state: "error", error: r.error ? code(r.error) : 'REWARDS_FAILED' }).where(eq(jobs.id, job.id));
        await db.update(profiles).set({ status: "closed", updatedAt: now() }).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId)));
        finished.add(job.id);
      }
      else if (status && ["closed", "error", "interrupted"].includes(status)) { await db.update(jobs).set({ state: "error", error: status === "closed" ? "CLOSED" : code(r.error) }).where(eq(jobs.id, job.id)); finished.add(job.id); }
    } else if (job.kind === 'rename') {
      // "Đổi username": window status (when this job opened it) and the outcome. The new @handle
      // itself arrives as a handle report (renames the account above).
      const status = typeof r.status === "string" && statuses.includes(r.status) ? r.status : null;
      if (status && !unchanged(job, status, r.profileId)) { await db.update(profiles).set(statusPatch(status)).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId), eq(profiles.id, String(r.profileId)))); remember(job, status); }
      if (r.done === true) {
        const handle = isRecord(r.rename) && typeof r.rename.handle === 'string' ? r.rename.handle.slice(0, 30) : null;
        await db.update(jobs).set({ state: r.error ? "error" : "done", error: r.error ? code(r.error) : null, ...(handle ? { result: JSON.stringify({ handle }) } : {}) }).where(eq(jobs.id, job.id));
        await db.update(profiles).set({ status: "closed", updatedAt: now() }).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId)));
        finished.add(job.id);
      }
      else if (status && ["closed", "error", "interrupted"].includes(status)) { await db.update(jobs).set({ state: "error", error: status === "closed" ? "CLOSED" : code(r.error) }).where(eq(jobs.id, job.id)); finished.add(job.id); }
    } else if (job.kind === 'post') {
      // Like "Ẩn bài": the window status (only when this job opened the profile) and the outcome,
      // with how many videos were posted. A window this job opened closes when the job ends.
      const status = typeof r.status === "string" && statuses.includes(r.status) ? r.status : null;
      if (status && !unchanged(job, status, r.profileId)) { await db.update(profiles).set(statusPatch(status)).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId), eq(profiles.id, String(r.profileId)))); remember(job, status); }
      const n10 = (v: unknown) => Math.max(0, Math.min(10, Math.floor(Number(v) || 0)));
      const post = isRecord(r.post) ? { posted: n10(r.post.posted), total: n10(r.post.total), ...(typeof r.post.error === 'string' ? { error: code(r.post.error) } : {}) } : null;
      // While it runs: which video, which step, how far the upload is (the web shows it live).
      if (r.done !== true && isRecord(r.post) && typeof r.post.step === 'string' && POST_STEPS.includes(r.post.step)) {
        const upload = Number(r.post.upload);
        await db.update(jobs).set({ result: JSON.stringify({ ...post, video: Math.max(1, n10(r.post.video)), step: r.post.step, ...(Number.isFinite(upload) ? { upload: Math.max(0, Math.min(100, Math.round(upload))) } : {}) }) }).where(eq(jobs.id, job.id));
      }
      if (r.done === true) {
        await db.update(jobs).set({ state: r.error ? "error" : "done", error: r.error ? code(r.error) : null, ...(post ? { result: JSON.stringify(post) } : {}) }).where(eq(jobs.id, job.id));
        await db.update(profiles).set({ status: "closed", updatedAt: now() }).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId)));
        finished.add(job.id);
      }
      else if (status && ["closed", "error", "interrupted"].includes(status)) { await db.update(jobs).set({ state: "error", error: status === "closed" ? "CLOSED" : code(r.error) }).where(eq(jobs.id, job.id)); finished.add(job.id); }
    } else if (job.kind === "close") {
      if (r.done === true) { await db.update(jobs).set({ state: r.error ? "error" : "done", error: r.error ? code(r.error) : null }).where(eq(jobs.id, job.id)); finished.add(job.id); }
    } else {
      const status = typeof r.status === "string" && statuses.includes(r.status) ? r.status : null;
      if (!status) continue;
      // A revoked/relocated generation cannot update the new profile. Same status → nothing to write.
      if (!unchanged(job, status, r.profileId)) {
        await db.update(profiles).set(statusPatch(status)).where(and(eq(profiles.accountId, job.accountId!), eq(profiles.jobId, job.id), eq(profiles.ownerUserId, device.ownerUserId), eq(profiles.id, String(r.profileId))));
        remember(job, status);
      }
      if (["closed", "error", "interrupted"].includes(status)) { await db.update(jobs).set({ state: status === "closed" ? "done" : "error", error: status === "closed" ? null : code(r.error) }).where(eq(jobs.id, job.id)); finished.add(job.id); }
    }
  }
  const allow = await allowedProfiles(device);
  const known = Array.isArray(b.knownJobs) ? b.knownJobs.filter(v => typeof v === 'string').slice(0, 50) : [];
  const candidates = await db.select().from(jobs).where(and(eq(jobs.deviceId, device.id), inArray(jobs.state, active))).orderBy(asc(jobs.createdAt)).limit(50);
  // "Đóng khi xong": a task that just ended closes its account's window, unless that account still
  // has other work queued (the next task continues in the same window and closes it at the end).
  // A window the task opened itself is already closed by the agent; this handles the kept ones.
  for (const jobId of finished) {
    const job = jobById.get(jobId);
    if (!job?.accountId || !['post', 'hide', 'feed', 'rename', 'password', 'rewards'].includes(job.kind) || !payloadFlag(job.payload, 'closeWhenDone')) continue;
    const win = allow.find(p => p.accountId === job.accountId);
    if (!win || candidates.some(j => j.accountId === job.accountId && j.id !== win.jobId)) continue;
    const owner = candidates.find(j => j.id === win.jobId);
    const row = { id: uuid(), ownerUserId: device.ownerUserId, deviceId: device.id, kind: 'close', accountId: job.accountId, proxyId: null,
      payload: JSON.stringify({ auto: true }), configKey: owner?.configKey ?? job.configKey, autofill: 0, createdAt: now(), expiresAt: now() + 600, state: 'queued' };
    await db.insert(jobs).values(row);
    candidates.push(row as typeof candidates[number]); // handed to the agent in this same sync
  }
  const maxWindows = device.maxWindows;
  // `capacity`: windows the agent can still open. `slots`: jobs it can still run at once
  // (agents before 1.0.6 run one job at a time and don't send it).
  let capacity = Number.isInteger(b.capacity) ? Math.max(0, Math.min(maxWindows, Number(b.capacity))) : 0;
  let slots = Number.isInteger(b.slots) ? Math.max(0, Math.min(maxWindows + 2, Number(b.slots))) : 1;
  const openProfiles = new Set(allow.map(p => p.accountId));
  const WORK = ['post', 'hide', 'feed', 'rename', 'password', 'rewards'];
  // One piece of work per account at a time: a queued post / hide / feed waits until the one already
  // running on that account ends, then continues in the same window (no close + reopen).
  const working = new Set(candidates.filter(j => WORK.includes(j.kind) && ['claimed', 'running'].includes(j.state)).map(j => j.accountId));
  const needsWindow = (j: typeof candidates[number]) => j.kind === 'open' || j.kind === 'register' || (WORK.includes(j.kind) && !openProfiles.has(j.accountId!));
  const picked: typeof candidates = [];
  for (const j of candidates.filter(j => j.kind === 'close').concat(candidates.filter(j => j.kind !== 'close'))) {
    if (known.includes(j.id)) continue;
    if (j.kind === 'close') { picked.push(j); continue; } // closing never waits for a free slot
    if (slots <= 0) continue;
    if (WORK.includes(j.kind) && j.state === 'queued' && working.has(j.accountId)) continue;
    // Opening a window (open, or Ẩn bài / Lướt feed / Đăng bài without an open window) needs a free window.
    const opens = needsWindow(j);
    if (opens && capacity <= 0) continue;
    if (picked.some(p => p.accountId !== null && p.accountId === j.accountId)) continue; // one job per account per round
    picked.push(j); slots--; if (opens) capacity--;
  }
  // Windows kept open after posting (an `open` marked auto) are given up only when another account
  // is waiting for a window: close the longest-open idle ones (no other job of that account active).
  // Windows the user opened themselves are never closed here.
  // Counted per account: a new account's `open` + its post need ONE window between them.
  const waiting = new Set(candidates.filter(j => j.state === 'queued' && !known.includes(j.id) && !picked.includes(j) && needsWindow(j)).map(j => j.accountId)).size;
  // Windows already on their way to closing will free their slots: don't close more for them.
  const freeing = candidates.filter(j => j.kind === 'close').length;
  if (waiting - freeing > 0 && capacity <= 0) {
    const byId = new Map(candidates.map(j => [j.id, j]));
    const isAuto = (payload: string | null) => { try { return JSON.parse(payload ?? '{}').auto === true; } catch { return false; } };
    const idle = allow.map(p => ({ p, owner: p.jobId ? byId.get(p.jobId) : undefined }))
      .filter(x => x.owner?.kind === 'open' && isAuto(x.owner.payload) && !candidates.some(j => j.accountId === x.p.accountId && j.id !== x.owner!.id))
      .sort((a, b) => a.owner!.createdAt - b.owner!.createdAt).slice(0, waiting - freeing);
    for (const x of idle) await db.insert(jobs).values({ id: uuid(), ownerUserId: device.ownerUserId, deviceId: device.id, kind: 'close', accountId: x.p.accountId,
      proxyId: null, payload: JSON.stringify({ auto: true }), configKey: x.owner!.configKey, autofill: 0, createdAt: now(), expiresAt: now() + 600 });
  }
  const handed: Array<{ id: string; kind: string }> = [];
  for (const next of picked) {
    const updated = await db.update(jobs).set({ state: next.state === 'running' ? 'running' : 'claimed' }).where(and(eq(jobs.id, next.id), eq(jobs.state, next.state))).returning({ id: jobs.id, kind: jobs.kind });
    if (updated[0]) handed.push(updated[0]);
  }
  return { allowed: allow.map(p => p.id), job: handed[0] ?? null, jobs: handed, maxWindows, leaseSeconds: 90, pollSeconds: allow.length || handed.length ? 3 : 15 };
}
export async function deviceSettings(owner: number, b: Record<string, unknown>) {
  const deviceId = str(b.id, 40);
  const max = Number(b.maxWindows);
  if (!Number.isInteger(max) || max < 1 || max > MAX_WINDOWS) fail(`Số luồng từ 1 đến ${MAX_WINDOWS}`);
  const updated = await db.update(devices).set({ maxWindows: max }).where(and(eq(devices.id, deviceId), eq(devices.ownerUserId, owner), eq(devices.revoked, 0))).returning({ id: devices.id });
  if (!updated.length) fail('Không tìm thấy máy', 404);
  return { ok: true };
}
async function proxySecret(p: typeof proxies.$inferSelect | null | undefined) {
  if (!p) return null;
  return { server: p.server, username: await decrypt(p.encUsername) ?? undefined, password: await decrypt(p.encPassword) ?? undefined };
}
export async function claim(device: Device, jobId: string) {
  const [j] = await db.select().from(jobs).where(and(eq(jobs.id, jobId), eq(jobs.deviceId, device.id), eq(jobs.ownerUserId, device.ownerUserId), inArray(jobs.state, ["claimed", "running"])));
  if (!j) fail("Lệnh hết hạn hoặc đã hủy", 409);
  try {
    if (j.expiresAt < now()) fail('Lệnh hết hạn', 409);
    let payload: Record<string, unknown>;
    if (j.kind === 'preview') {
      const config = await effective(device.ownerUserId, j.accountId!);
      const [settings] = await db.select().from(browserPosting).where(and(eq(browserPosting.accountId, j.accountId!), eq(browserPosting.ownerUserId, device.ownerUserId), eq(browserPosting.deviceId, device.id)));
      if (!settings || j.configKey !== config.key || j.payload !== JSON.stringify({ folder: settings.folder, caption: settings.caption })) fail('Cấu hình đã đổi. Hãy xem trước lại', 409);
      payload = { accountId: j.accountId, username: config.account.username, ...JSON.parse(j.payload!) };
    } else if (j.kind === "check_proxy") {
      const p = await proxyFor(device.ownerUserId, j.proxyId!);
      if (!p.enabled || String(p.revision) !== j.configKey) fail("Cấu hình proxy đã đổi", 409);
      payload = { proxy: await proxySecret(p) };
    } else if (j.kind === 'list_files') {
      payload = JSON.parse(j.payload!);
    } else {
      // The program was replaced by an older one after the files were picked: it would post others.
      if (j.kind === 'post' && JSON.parse(j.payload!).files && !atLeast(device.version, PICK_FILES_VERSION)) fail(PICK_FILES_UPDATE, 409);
      const e = await effective(device.ownerUserId, j.accountId!);
      let [p] = await db.select().from(profiles).where(eq(profiles.accountId, j.accountId!));
      // Ẩn bài / Lướt feed / Đăng bài reuse a window already open on this device (its open job still
      // running); otherwise they open the profile themselves, exactly like an `open` job.
      const selfOpening = j.kind === 'hide' || j.kind === 'feed' || j.kind === 'post' || j.kind === 'rename' || j.kind === 'password' || j.kind === 'rewards';
      let reuse = false;
      if (selfOpening && p && p.ownerUserId === device.ownerUserId && p.deviceId === device.id && p.status !== 'revoked' && p.jobId) {
        const [current] = await db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.id, p.jobId), eq(jobs.state, 'running'), eq(jobs.deviceId, device.id)));
        reuse = !!current;
      }
      const opens = j.kind === "open" || j.kind === 'register' || (selfOpening && !reuse);
      if (opens && (e.key !== j.configKey || e.proxy?.enabled === 0)) fail("Cấu hình đã đổi; hãy mở lại", 409);
      if (opens) {
        if (p && p.ownerUserId === device.ownerUserId && p.status !== "revoked" && p.deviceId !== device.id) fail("Hồ sơ nằm trên máy khác", 409);
        if (!p || p.ownerUserId !== device.ownerUserId || p.status === "revoked") {
          // A brand-new profile has no saved TikTok login.
          const fresh = { accountId: j.accountId!, ownerUserId: device.ownerUserId, deviceId: device.id, id: uuid(), status: "closed", updatedAt: now(), loggedInAt: null };
          await db.insert(profiles).values(fresh).onConflictDoUpdate({ target: profiles.accountId, set: fresh });
          [p] = await db.select().from(profiles).where(eq(profiles.accountId, j.accountId!));
        }
        await db.update(profiles).set({ jobId: j.id, status: "starting", proxyLabel: e.label, configKey: e.key, updatedAt: now() }).where(and(eq(profiles.accountId, j.accountId!), eq(profiles.ownerUserId, device.ownerUserId)));
      }
      if (!p || p.ownerUserId !== device.ownerUserId || p.deviceId !== device.id) fail("Không tìm thấy hồ sơ trên máy này", 409);
      // Mail credentials go out only when opening a window with autofill — for reading the
      // emailed TikTok code when the account has no 2FA.
      const mail = opens && j.autofill ? {
        email: await decrypt(e.account.encEmail), mailPassword: await decrypt(e.account.encEmailPassword),
        recoveryEmail: await decrypt(e.account.encRecoveryEmail), mailRefreshToken: await decrypt(e.account.encMailToken), mailClientId: e.account.mailClientId,
      } : {};
      payload = { accountId: j.accountId, profileId: p.id, username: e.account.username, password: opens && j.autofill ? await decrypt(e.account.encPassword) : null, twofa: opens && j.autofill ? await decrypt(e.account.enc2fa) : null, ...mail, autofill: !!j.autofill, proxy: opens ? await proxySecret(e.proxy) : null, ...(j.kind === 'post' ? JSON.parse(j.payload!) : {}), ...((j.kind === 'feed' || j.kind === 'rename') && j.payload ? JSON.parse(j.payload) : {}), ...(selfOpening ? { reuse } : {}), ...(j.kind === 'close' && closeIsAuto(j.payload) ? { auto: true } : {}), ...(j.kind === 'register' ? { register: true } : {}),
        // Đổi mật khẩu: the new password (decrypted only here, for this one job) and the email to reset.
        ...(j.kind === 'password' ? { newPassword: await decrypt(String(JSON.parse(j.payload ?? '{}').newPassword ?? '')), email: await decrypt(e.account.encEmail) } : {}) };
    }
    const changed = await db.update(jobs).set({ state: "running" }).where(and(eq(jobs.id, j.id), inArray(jobs.state, ["claimed", "running"]))).returning({ id: jobs.id });
    if (!changed.length) fail("Lệnh đã bị hủy", 409);
    if (j.kind === 'register') await db.update(registrations).set({ state: 'opened' })
      .where(and(eq(registrations.accountId, j.accountId!), eq(registrations.ownerUserId, device.ownerUserId), eq(registrations.state, 'pending')));
    // Check ownership again after the writes, before returning decrypted material.
    if (j.accountId) await accountFor(device.ownerUserId, j.accountId);
    const [stillAllowed] = await db.select({ id: devices.id }).from(devices).innerJoin(appUsers, eq(appUsers.id, devices.ownerUserId)).where(and(eq(devices.id, device.id), eq(devices.revoked, 0), eq(appUsers.isActive, 1)));
    if (!stillAllowed) fail('Thiết bị đã bị thu hồi', 401);
    return { id: j.id, kind: j.kind, ownerId: device.ownerUserId, expiresAt: j.expiresAt, ...payload };
  } catch (e) {
    await db.update(jobs).set({ state: "error", error: "CONFIG_CHANGED" }).where(eq(jobs.id, j.id));
    throw e;
  }
}
