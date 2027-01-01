import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { hostname } from 'node:os';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { settings, saveSettings, validateOrigin, root, siteKey, saveJson, type Settings } from './storage.js';
import { openSession, checkProxy, mainPage, type Job, type Report, type Session } from './browser.js';
import { Operation } from './operation.js';
import { readPassword } from './password.js';
import { postVideo, saveDebug, listVideos, fileChunks, type PostProgress } from './posting.js';
import { opensOwnWindow } from './jobs.js';
import { proxyProblem } from './proxy.js';
import { hidePosts, waitForLogin, type HideProgress } from './hide.js';
import { browseFeed, type FeedProgress } from './feed.js';
import { startManager, openManagerWindow, ensureShortcut, readArrange, ensureBoard, type Tile, type TilePost, type LastResult } from './manager.js';
import { Glue, GLUE_SOURCE } from './glue.js';
import { renameAccount } from './rename.js';
import { changePassword } from './changepw.js';
import { checkRewards, rewardsText, type RewardsResult } from './rewards.js';
import { inEnglish } from './login.js';
import { ensureAutostart, disableAutostart, EXIT_NO_RESTART } from './autostart.js';

const VERSION = '1.0.38';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function api<T>(s: Pick<Settings, 'origin'> & Partial<Settings>, route: string, body: unknown): Promise<T> {
  const payload = JSON.stringify(body).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const res = await fetch(`${s.origin}/api/browser/agent/${route}`, { method: 'POST', redirect: 'error',
    headers: { 'X-Body': payload, ...(s.token ? { Authorization: `Bearer ${s.token}` } : {}) }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(route === 'login' && res.status === 401 ? 'INVALID_LOGIN' : res.status === 429 ? 'LOGIN_RATE_LIMIT' : res.status === 401 ? 'REVOKED' : 'NETWORK');
  return res.json() as Promise<T>;
}
async function setup() {
  const guard = await acquireLock();
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const origin = validateOrigin((await rl.question('Website [https://social-manager.congtrieugvm.workers.dev]: ')).trim() || 'https://social-manager.congtrieugvm.workers.dev');
    const username = (await rl.question('Tai khoan website: ')).trim();
    rl.close();
    let password = await readPassword();
    const previous = await settings().catch(() => null);
    let enrolled: { token: string; ownerId: number; deviceId: string };
    try { enrolled = await api<typeof enrolled>({ origin }, 'login', { username, password, name: hostname(), version: VERSION, deviceToken: previous?.origin === origin ? previous.token : undefined }); }
    finally { password = ''; }
    await saveSettings({ origin, ...enrolled });
    console.log('Da dang nhap va ghep may. Dang tai browser; neu loi, chay Download-browser.cmd.');
    await fetchBrowser();
  } finally { rl.close(); guard.close(); }
}
function progress(stage: string) {
  console.log(JSON.stringify({ stage }));
}
async function setupWindow() {
  let input = '';
  for await (const chunk of stdin) {
    input += chunk.toString();
    if (input.length > 8000) throw new Error('INVALID_LOGIN');
  }
  const credentials = JSON.parse(input) as { username: string; password: string };
  input = '';
  const origin = 'https://social-manager.congtrieugvm.workers.dev';
  const guard = await acquireLock();
  try {
    progress('login');
    const previous = await settings().catch(() => null);
    const enrolled = await api<{ token: string; ownerId: number; deviceId: string }>({ origin }, 'login', {
      username: credentials.username, password: credentials.password, name: hostname(), version: VERSION,
      deviceToken: previous?.origin === origin ? previous.token : undefined,
    });
    credentials.password = '';
    await saveSettings({ origin, ...enrolled });
    progress('install');
    await fetchBrowser();
  } finally {
    credentials.password = '';
    await new Promise<void>(resolve => guard.close(() => resolve()));
  }
  progress('connect');
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'agent'], {
      detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const timer = setTimeout(() => {
      child.disconnect(); child.unref(); reject(new Error('CONNECT_PENDING'));
    }, 45000);
    child.once('error', () => { clearTimeout(timer); reject(new Error('NETWORK')); });
    child.once('exit', () => { clearTimeout(timer); reject(new Error('NETWORK')); });
    child.on('message', message => {
      if (message === 'connected') {
        clearTimeout(timer); child.disconnect(); child.unref(); resolve();
      }
    });
  });
  progress('connected');
}
async function fetchBrowser() {
  // Resolve the package's declared CLI rather than relying on PATH.
  const pkg = JSON.parse(await readFile(new URL('../node_modules/camoufox/package.json', import.meta.url), 'utf8'));
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.camoufox;
  const path = new URL('../node_modules/camoufox/' + bin, import.meta.url);
  await new Promise<void>((resolve, reject) => {
    const p = spawn(process.execPath, [decodeURIComponent(path.pathname).replace(/^\/(\w:)/, '$1'), 'fetch', 'official/158.0.1-beta.41'], { stdio: 'inherit', windowsHide: true });
    p.on('error', reject); p.on('exit', code => code === 0 ? resolve() : reject(new Error('BROWSER_DOWNLOAD_FAILED')));
  });
}
async function acquireLock() {
  // A Windows named pipe is an OS-owned singleton lock, automatically released after crash.
  const guard = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => { guard.once('error', () => reject(new Error('AGENT_ALREADY_RUNNING'))); guard.listen('\\\\.\\pipe\\SocialManagerBrowser-' + siteKey(root, 0), resolve); });
  return guard;
}
async function run() {
  // Not paired yet: nothing to connect to (the autostart supervisor must not loop on this).
  const s = await settings().catch(() => { throw new Error('NOT_PAIRED'); });
  const guard = await acquireLock();
  const runId = randomUUID();
  const sessions = new Map<string, Session>();
  const reports = new Map<string, Report>();
  const journalFile = join(root, `jobs-${siteKey(s.origin, s.ownerId)}.json`);
  let journal: string[] = [];
  try { journal = JSON.parse(await readFile(journalFile, 'utf8')); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  let stopped = false, lastLease = 0, lastStart = 0, backoff = 3000;
  // Several jobs run at once (one per account); the website sets how many windows this machine may keep open.
  let maxWindows = 3, opening = 0;
  const running = new Map<string, { operation: Operation; profileId?: string; kind: string; startedAt: number; hide?: HideProgress; post?: TilePost; feed?: FeedProgress }>();
  // The last post / hide / feed outcome in each window, for the Browser Manager tile ("Đã đăng 3/3",
  // or the error and how many got posted). Kept while the window is open.
  const lastResult = new Map<string, LastResult>();
  const finish = (job: Job, r: Omit<LastResult, 'kind' | 'at'>) => { if (job.profileId && ['post', 'hide', 'feed', 'rename', 'password', 'rewards'].includes(job.kind)) lastResult.set(job.profileId, { kind: job.kind, at: Date.now(), ...r }); };
  // Claimed jobs from the moment of the claim until execute() ends (running covers only part of it).
  const inFlight = new Map<string, Job>();
  // For the Browser Manager tiles: last window status and when each window opened.
  const windowStatus = new Map<string, string>(), openedAt = new Map<string, number>();
  const mailReported = new Set<string>(); // profileIds whose captured mail token was already reported
  let journalWrite: Promise<void> = Promise.resolve();
  let manager: Awaited<ReturnType<typeof startManager>> | null = null;
  let allowed = new Set<string>();
  const stopFile = join(root, 'stop'); await unlink(stopFile).catch(() => {});
  await writeFile(join(root, 'running.pid'), String(process.pid));
  // "Gom vào bảng" (Browser Manager): the browsers live INSIDE the board. The glue helper (src/glue.ts)
  // catches each browser window the moment it appears and puts it in the board (never over the app
  // the user works in), keeps every window in its cell, follows the board, minimizes with it and
  // keeps them off the taskbar. Before a window opens, the board is opened if needed — quietly,
  // minimized on the taskbar — and nothing is brought to the front by itself (only "Xếp lại").
  const glueFile = join(root, 'glue.cs');
  await writeFile(glueFile, GLUE_SOURCE);
  const glue = new Glue(glueFile);
  let stageSide = 0; // the board's list column, in screen pixels (reported by the board page)
  let boardCheckedAt = 0;
  const pushGlue = async (show = false, raise = false) => {
    const cfg = await readArrange();
    const ids = [...sessions.keys()].sort((a, b) => (openedAt.get(a) ?? 0) - (openedAt.get(b) ?? 0));
    if (show && cfg.auto && manager?.url && Date.now() - boardCheckedAt > 15000) { await ensureBoard(manager.url, true); boardCheckedAt = Date.now(); }
    glue.update({ ids, cols: cfg.cols, side: stageSide, on: cfg.auto, raise, warm: show });
    return ids.length;
  };
  let arrangeTimer: ReturnType<typeof setTimeout> | undefined;
  let arrangeShow = false;
  const scheduleArrange = (show = false) => {
    arrangeShow ||= show;
    clearTimeout(arrangeTimer);
    arrangeTimer = setTimeout(() => { const raise = arrangeShow; arrangeShow = false; void pushGlue(raise).catch(() => {}); }, 800);
  };
  async function close(id: string) {
    const session = sessions.get(id); if (!session) return;
    try { await session.close(); sessions.delete(id); lastResult.delete(id); scheduleArrange(); for (const k of [id, `${id}:handle`, `${id}:login`]) mailReported.delete(k); reports.set(session.job.id, { jobId: session.job.id, profileId: id, status: 'closed' }); }
    catch { console.error('PROFILE_BUSY: Khong dong duoc cua so; ho so van bi khoa.'); }
  }
  const cancelProfile = async (id: string) => { for (const r of running.values()) if (r.profileId === id) await r.operation.cancel().catch(() => {}); };
  const cancelAll = () => { for (const r of running.values()) void r.operation.cancel().catch(() => {}); };
  // Space window launches 2 s apart even when several start together.
  const startGate = async () => { const at = Math.max(Date.now(), lastStart + 2000); lastStart = at; await sleep(at - Date.now()); };
  // Journal writes go one after another (they share a temp file).
  const remember = (id: string) => {
    journal = [...journal, id].slice(-2000);
    const write = journalWrite.then(() => saveJson(journalFile, journal));
    journalWrite = write.catch(() => {});
    return write;
  };
  const watchdog = setInterval(() => {
    if (Date.now() - lastLease > 90000) { allowed.clear(); cancelAll(); for (const id of sessions.keys()) void close(id); }
  }, 1000);
  process.on('SIGINT', () => { stopped = true; }); process.on('SIGTERM', () => { stopped = true; });
  async function openWindow(job: Job, task: Operation) {
    opening++;
    try {
      await startGate(); task.check();
      // The board is there and the glue is watching BEFORE the window appears: it goes straight in.
      await pushGlue(true).catch(() => 0);
      const session = await openSession(s.origin, job, task, (step, detail) => reports.set(`${job.id}:step`, { jobId: job.id, step: { name: step, ...(detail ? { detail } : {}) } })); sessions.set(job.profileId!, session); openedAt.set(job.profileId!, Date.now()); scheduleArrange(true);
      return session;
    } finally { opening--; }
  }
  async function execute(job: Job) {
    const task = new Operation(() => !stopped && Date.now() - lastLease <= 90000 && (!job.profileId || allowed.has(job.profileId)));
    // One job per browser profile at a time. An `open` still launching this profile's window is
    // waited for (a post queued right behind it then works in that same window); anything else
    // already running on the profile is PROFILE_BUSY.
    if (job.profileId) {
      const until = Date.now() + 15 * 60_000; // the login may keep retrying for several minutes
      while ([...running.values()].some(r => r.profileId === job.profileId && r.kind === 'open') && Date.now() < until && !stopped) await sleep(1000);
      if ([...running.values()].some(r => r.profileId === job.profileId)) {
        reports.set(job.id, { jobId: job.id, profileId: job.profileId, status: 'error', done: true, error: 'PROFILE_BUSY' });
        job.password = null; job.twofa = null; return;
      }
    }
    running.set(job.id, { operation: task, profileId: job.profileId, kind: job.kind, startedAt: Date.now() });
    // A job starting in a window that is already open: show the board and the windows too.
    if (['post', 'hide', 'feed', 'rename', 'password', 'rewards'].includes(job.kind) && job.profileId && sessions.has(job.profileId)) scheduleArrange(true);
    try {
      if (journal.includes(job.id)) { reports.set(job.id, { jobId: job.id, profileId: job.profileId, status: 'interrupted', done: true, error: 'INTERRUPTED' }); return; }
      await remember(job.id);
      if (job.expiresAt * 1000 < Date.now() || Date.now() - lastLease > 90000) throw new Error('INTERRUPTED');
      if (job.kind === 'post') {
        // Reuse the account's open window, or open its profile like an `open` job: the saved login
        // is used, or it logs in. No need to open the browser before posting.
        // Post N videos in this one open session (each reserves the next unused file); scheduleAts
        // holds one time per post (null = post now). Old payloads carry a single scheduleAt.
        const times = Array.isArray(job.scheduleAts) && job.scheduleAts.length ? job.scheduleAts : [job.scheduleAt ?? null];
        let posted = 0, video = 0; let lastError: unknown;
        // Live progress for the web ("Đăng video 2/3 · Đang tải lên 35%"); the final report below
        // replaces it (same key).
        const progress = (p: PostProgress) => { const r = running.get(job.id); if (r) r.post = { posted, total: times.length, video: Math.max(1, video), step: p.step, ...(p.upload != null ? { upload: p.upload } : {}) }; return reports.set(`${job.id}:post`, { jobId: job.id,
          post: { posted, total: times.length, video: Math.max(1, video), step: p.step, ...(p.upload != null ? { upload: p.upload } : {}) } }); };
        let session = sessions.get(job.profileId!);
        if (!session) { if (job.reuse) throw new Error('POST_MANUAL'); progress({ step: 'window' }); session = await openWindow(job, task); }
        const active = session;
        await task.own(() => active.close());
        progress({ step: 'login' });
        try { await waitForLogin(active, task, () => {}); }
        catch (e) {
          // Stuck signing in (CAPTCHA, verification, wrong password…): keep what the window showed and
          // how the login went, for diagnosis (posting\debug), then report it.
          const shown = await mainPage(active.context).catch(() => null);
          if (shown) await saveDebug(shown, job, 'login', new Error((e instanceof Error ? e.message : String(e)) + ' · login: ' + JSON.stringify(active.login ?? null))).catch(() => {});
          throw e instanceof Error && e.message === 'HIDE_MANUAL' ? new Error('POST_MANUAL') : e;
        }
        for (const [i, when] of times.entries()) {
          video++;
          // "Chọn file": the files the user picked for this account, one per post, in that order.
          try { await postVideo(s.origin, active, { ...job, scheduleAt: when ?? undefined, ...(job.files ? { file: job.files[i] ?? '' } : {}) }, task, progress); posted++; }
          catch (e) { lastError = e; break; } // stop on the first failure (e.g. folder ran out)
        }
        if (posted === 0) { const r = running.get(job.id); if (r) r.post = { posted: 0, total: times.length, video: Math.max(1, video) }; throw lastError instanceof Error ? lastError : new Error('POST_MANUAL'); }
        finish(job, { ok: !(lastError instanceof Error), posted, total: times.length, ...(lastError instanceof Error ? { error: lastError.message } : {}) });
        // Own key: a window this job opened reports its status under job.id every loop and would
        // overwrite (lose) this outcome before it is sent.
        reports.set(`${job.id}:post`, { jobId: job.id, done: true, post: { posted, total: times.length, ...(lastError instanceof Error ? { error: lastError.message } : {}) } });
      }
      else if (job.kind === 'list_files') {
        // "Chọn file": the folder's unposted videos, for the web to pick from. A long list goes in
        // parts, one per sync (the next one only after the server has the previous one).
        const { files, total, used } = await listVideos(s.origin, job);
        const chunks = fileChunks(files), key = `${job.id}:files`;
        for (const [part, chunk] of chunks.entries()) {
          while (reports.has(key)) { task.check(); await sleep(200); }
          reports.set(key, { jobId: job.id, files: chunk, part, total, used, ...(part === chunks.length - 1 ? { done: true } : {}) });
        }
      }
      else if (job.kind === 'check_proxy') reports.set(job.id, { jobId: job.id, done: true, ...await checkProxy(job, task) });
      else if (job.kind === 'hide') {
        // Reuse the open window when there is one; otherwise open the profile like an `open` job.
        let session = sessions.get(job.profileId!);
        if (!session) {
          if (job.reuse) throw new Error('HIDE_MANUAL');
          session = await openWindow(job, task);
        }
        const active = session;
        await task.own(() => active.close());
        const progress = (hide: HideProgress) => { reports.set(`${job.id}:hide`, { jobId: job.id, hide }); const r = running.get(job.id); if (r) r.hide = hide; };
        await waitForLogin(active, task, progress);
        const result = await hidePosts(active, job, task, progress);
        finish(job, { ok: result.status === 'completed', hide: { changed: result.changed, skipped: result.skipped }, ...(result.status === 'completed' ? {} : { error: result.status === 'stopped' ? 'INTERRUPTED' : 'HIDE_FAILED' }) });
        reports.set(`${job.id}:hide`, { jobId: job.id, hide: result, done: true,
          ...(result.status === 'completed' ? {} : { error: result.status === 'stopped' ? 'INTERRUPTED' : 'HIDE_FAILED' }) });
      }
      else if (job.kind === 'feed') {
        // "Lướt feed": reuse an open window or open the profile, then browse For You like a human.
        let session = sessions.get(job.profileId!);
        if (!session) { if (job.reuse) throw new Error('FEED_MANUAL'); session = await openWindow(job, task); }
        const active = session;
        await task.own(() => active.close());
        const progress = (feed: FeedProgress) => { const r = running.get(job.id); if (r) r.feed = feed; return reports.set(`${job.id}:feed`, { jobId: job.id, feed }); };
        const result = await browseFeed(active, job, task, progress);
        finish(job, { ok: result.status === 'completed', feed: { watched: result.watched, liked: result.liked }, ...(result.status === 'completed' ? {} : { error: result.status === 'stopped' ? 'INTERRUPTED' : 'FEED_FAILED' }) });
        reports.set(`${job.id}:feed`, { jobId: job.id, feed: result, done: true,
          ...(result.status === 'completed' ? {} : { error: result.status === 'stopped' ? 'INTERRUPTED' : 'FEED_FAILED' }) });
      }
      else if (job.kind === 'rename') {
        // "Đổi username": reuse the open window or open the profile, then change it in Edit profile.
        let session = sessions.get(job.profileId!);
        if (!session) { if (job.reuse) throw new Error('RENAME_FAILED'); session = await openWindow(job, task); }
        const active = session;
        await task.own(() => active.close());
        await waitForLogin(active, task, () => {});
        const page = await mainPage(active.context);
        const step = (text: string) => reports.set(`${job.id}:step`, { jobId: job.id, step: { name: 'rename', detail: text.slice(0, 100) } });
        const handle = await renameAccount(page, active.job.username ?? '', job.rename ?? '', task, step);
        // The window now belongs to the new @handle (identity checks), and the web learns it.
        active.job.username = handle; job.username = handle;
        reports.set(`${job.id}:handle`, { jobId: job.id, handle });
        finish(job, { ok: true, handle });
        reports.set(`${job.id}:rename`, { jobId: job.id, done: true, rename: { handle } });
      }
      else if (job.kind === 'password') {
        // "Đổi mật khẩu": TikTok's reset form in the account's own window (signed out first, signed
        // back in with the new password by the form itself).
        let session = sessions.get(job.profileId!);
        if (!session) { if (job.reuse) throw new Error('PASSWORD_FAILED'); session = await openWindow(job, task); }
        const active = session;
        await task.own(() => active.close());
        const page = await mainPage(active.context);
        const step = (text: string) => reports.set(`${job.id}:step`, { jobId: job.id, step: { name: 'password', detail: text.slice(0, 100) } });
        const newPassword = job.newPassword ?? '';
        job.newPassword = null;
        active.pauseCodeWatch?.(true);
        try {
          const handle = await changePassword(page, job.email ?? active.email ?? '', newPassword, active.job.username ?? '', task, { getMailCode: active.getMailCode, onStep: step });
          finish(job, { ok: true, handle });
          reports.set(`${job.id}:password`, { jobId: job.id, done: true, password: { handle } });
        } finally { active.pauseCodeWatch?.(false); }
      }
      else if (job.kind === 'rewards') {
        // "Kiểm tra Creator Rewards": sign in, open TikTok Studio → Monetization and read the state
        // (read-only, nothing is clicked), then leave the window on TikTok's home page.
        let session = sessions.get(job.profileId!);
        if (!session) { if (job.reuse) throw new Error('REWARDS_MANUAL'); session = await openWindow(job, task); }
        const active = session;
        await task.own(() => active.close());
        const step = (text: string) => reports.set(`${job.id}:step`, { jobId: job.id, step: { name: 'rewards', detail: text.slice(0, 100) } });
        try { await waitForLogin(active, task, p => { step(p.message); }); }
        catch (e) { throw e instanceof Error && e.message === 'HIDE_MANUAL' ? new Error('REWARDS_MANUAL') : e; }
        const page = await mainPage(active.context);
        let rewards: RewardsResult;
        try { rewards = await checkRewards(page, task, step); }
        finally { await page.goto(inEnglish('https://www.tiktok.com/'), { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}); }
        finish(job, { ok: true, text: rewardsText(rewards) });
        reports.set(`${job.id}:rewards`, { jobId: job.id, done: true, rewards });
      }
      else if (job.kind !== 'open' && job.kind !== 'register') throw new Error('UNSUPPORTED');
      else {
        await openWindow(job, task);
        if (stopped || Date.now() - lastLease > 90000 || !allowed.has(job.profileId!)) await close(job.profileId!);
      }
    } catch (e) {
      let error = e instanceof Error && ['PROFILE_BUSY', 'INTERRUPTED', 'WRONG_PASSWORD', 'FOLDER_EMPTY', 'FOLDER_INVALID', 'FILE_MISSING', 'FILE_USED', 'POST_UNKNOWN', 'POST_MANUAL', 'POST_SCHEDULE_MANUAL', 'UPLOAD_FAILED', 'HIDE_MANUAL', 'HIDE_FAILED', 'FEED_MANUAL', 'FEED_FAILED', 'RENAME_FAILED', 'RENAME_TAKEN', 'RENAME_LIMIT', 'PASSWORD_FAILED', 'PASSWORD_UNKNOWN', 'PASSWORD_NO_MAIL', 'REWARDS_MANUAL', 'REWARDS_FAILED'].includes(e.message) ? e.message : job.proxy ? 'PROXY_FAILED' : 'BROWSER_FAILED';
      // Say what is wrong with the proxy: login refused (expired) or its server not answering.
      if (error === 'PROXY_FAILED' && job.proxy) error = await proxyProblem(job.proxy);
      const was = running.get(job.id)?.post;
      finish(job, { ok: false, error, ...(was ? { posted: was.posted, total: was.total } : {}) });
      // A window this job opened keeps reporting its status under job.id; give the outcome its own key.
      reports.set(sessions.get(job.profileId!)?.job.id === job.id ? `${job.id}:done` : job.id, { jobId: job.id, profileId: job.profileId, status: 'error', done: true, error });
    } finally { job.password = null; job.twofa = null; running.delete(job.id); }
  }
  try {
    console.log('Da san sang nhan lenh. Dung bang Stop hoac Ctrl+C.');
    // Browser Manager: live tiles of every open window, on this PC only.
    manager = await startManager({
      tiles: () => [...sessions.entries()].map(([id, session]): Tile => {
        const job = [...running.values()].find(r => r.profileId === id && r.kind !== 'open');
        return { profileId: id, username: session.job.username ?? '?', status: windowStatus.get(id) ?? 'starting', openedAt: openedAt.get(id) ?? Date.now(),
          ...(job ? { job: { kind: job.kind, startedAt: job.startedAt,
            ...(job.hide ? { hide: { changed: job.hide.changed, skipped: job.hide.skipped, message: job.hide.message } } : {}),
            ...(job.post ? { post: job.post } : {}),
            ...(job.feed ? { feed: { watched: job.feed.watched, liked: job.feed.liked, message: job.feed.message } } : {}) } } : {}),
          ...(lastResult.has(id) ? { last: lastResult.get(id) } : {}) };
      }),
      page: id => { const pages = sessions.get(id)?.context.pages() ?? []; return pages.filter(p => !p.isClosed()).at(-1); },
      close: async id => { await cancelProfile(id); await close(id); },
      limit: () => ({ max: maxWindows, used: sessions.size, opening }),
      arrange: raise => pushGlue(false, raise),
      stage: px => { if (px !== stageSide) { stageSide = px; void pushGlue(false).catch(() => {}); } },
    }).catch(() => null);
    const agentDir = fileURLToPath(new URL('..', import.meta.url));
    if (manager?.url) ensureShortcut(agentDir);
    // Paired: start by itself at every Windows sign-in from now on.
    void ensureAutostart(agentDir).catch(() => {});
    while (!stopped) {
      try { await readFile(stopFile); stopped = true; break; } catch { /* absent */ }
      try {
        for (const [id, session] of sessions) {
          const status = await session.inspect(); reports.set(session.job.id, { jobId: session.job.id, profileId: id, status }); windowStatus.set(id, status);
          // A mailbox OAuth token captured during this login is reported once, for the server to store.
          if (session.mailCapture && !mailReported.has(id)) { mailReported.add(id); reports.set(`${session.job.id}:mail`, { jobId: session.job.id, mail: session.mailCapture }); }
          // The real @handle found after logging in (saved one was stale) — reported once.
          if (session.handle && !mailReported.has(`${id}:handle`)) { mailReported.add(`${id}:handle`); reports.set(`${session.job.id}:handle`, { jobId: session.job.id, handle: session.handle }); }
          // How the login went when this window opened (the web shows a green icon for a saved login).
          if (session.login && !mailReported.has(`${id}:login`)) { mailReported.add(`${id}:login`); reports.set(`${session.job.id}:login`, { jobId: session.job.id, login: session.login.result }); }
          // A later window for this profile is a new session: let it report again.
          if (status === 'closed') { sessions.delete(id); scheduleArrange(); for (const k of [id, `${id}:handle`, `${id}:login`]) mailReported.delete(k); }
        }
        const sent = [...reports.values()].slice(0, 25); // the server reads at most 25 per sync
        // Every job this agent holds — including ones still waiting for their window (inFlight) —
        // or the server hands them out again and they run twice.
        const knownJobs: string[] = [...sessions.values()].map(session => session.job.id).concat([...reports.keys()], [...running.keys()], [...inFlight.keys()]);
        const capacity = Math.max(0, maxWindows - sessions.size - opening);
        const slots = Math.max(0, maxWindows + 2 - running.size);
        const sync = await api<{ allowed: string[]; job: { id: string; kind: string } | null; jobs?: Array<{ id: string; kind: string }>; maxWindows?: number; pollSeconds: number }>(s, 'sync', { runId, version: VERSION, capacity, slots, reports: sent, knownJobs });
        // Keys are job IDs or `${jobId}:hide`; drop exactly the objects that were sent.
        for (const [key, r] of reports) if (sent.includes(r)) reports.delete(key);
        lastLease = Date.now(); allowed = new Set(sync.allowed); backoff = 3000;
        if (Number.isInteger(sync.maxWindows)) maxWindows = Math.max(1, Math.min(10, sync.maxWindows!));
        if (process.connected) process.send?.('connected');
        for (const r of running.values()) if (r.profileId && !allowed.has(r.profileId)) await r.operation.cancel().catch(() => {});
        for (const id of sessions.keys()) if (!allowed.has(id)) await close(id);
        for (const next of sync.jobs ?? (sync.job ? [sync.job] : [])) {
          // Already being handled here (e.g. a post still waiting for its window): never run it twice.
          if (inFlight.has(next.id) || running.has(next.id)) continue;
          try {
            const job = await api<Job>(s, 'claim', { id: next.id });
            if (job.kind === 'close' && job.auto && job.profileId && ([...running.values()].some(r => r.profileId === job.profileId) || [...inFlight.values()].some(j => j.profileId === job.profileId))) {
              // A window closed only to make room is never taken from a job still working in it.
              reports.set(job.id, { jobId: job.id, done: true, error: 'PROFILE_BUSY' });
              continue;
            }
            if (job.kind === 'close') {
              // Stop whatever runs in that window, then close it.
              await cancelProfile(job.profileId!);
              await close(job.profileId!);
              reports.set(job.id, { jobId: job.id, done: true, ...(sessions.has(job.profileId!) ? { error: 'PROFILE_BUSY' } : {}) });
              continue;
            }
            // `allowed` came from the sync BEFORE this claim: a job that opens its own window must
            // allow its profile now, or its first check sees "not allowed" and stops (INTERRUPTED).
            if (job.profileId && opensOwnWindow(job)) allowed.add(job.profileId);
            inFlight.set(job.id, job);
            void execute(job).finally(() => inFlight.delete(job.id));
          } catch { /* expired or cancelled meanwhile */ }
        }
        await sleep(running.size || sessions.size || reports.size ? 3000 : sync.pollSeconds * 1000);
      } catch (e) {
        if (e instanceof Error && e.message === 'REVOKED') { stopped = true; break; }
        console.error('NETWORK: Dang thu ket noi lai.');
        await sleep(backoff + Math.random() * 1000); backoff = Math.min(60000, backoff * 2);
      }
    }
  } finally {
    allowed.clear(); lastLease = 0;
    cancelAll();
    while (running.size) await sleep(250);
    for (const id of sessions.keys()) await close(id);
    await api(s, 'sync', { runId, capacity: 0, slots: 0, reports: [...reports.values()] }).catch(() => {});
    glue.stop();
    await manager?.close().catch(() => {});
    clearInterval(watchdog); guard.close(); await unlink(join(root, 'running.pid')).catch(() => {});
  }
}
async function main() {
  if (process.platform !== 'win32') throw new Error('WINDOWS_REQUIRED');
  await mkdir(root, { recursive: true });
  if (process.argv[2] === 'setup-window') await setupWindow();
  else if (process.argv[2] === 'setup') await setup();
  else if (process.argv[2] === 'fetch') await fetchBrowser();
  else if (process.argv[2] === 'stop') await writeFile(join(root, 'stop'), 'stop');
  else if (process.argv[2] === 'manager') await openManagerWindow();
  else if (process.argv[2] === 'autostart' && process.argv[3] === 'off') { await disableAutostart(); console.log('Da tat tu dong chay khi mo may.'); }
  else await run();
}
main().catch(e => {
  const codes = ['INVALID_LOGIN', 'LOGIN_RATE_LIMIT', 'AGENT_ALREADY_RUNNING', 'BROWSER_DOWNLOAD_FAILED', 'CONNECT_PENDING'];
  if (process.argv[2] === 'setup-window') console.log(JSON.stringify({ error: codes.includes(e?.message) ? e.message : 'NETWORK' }));
  else console.error('Khong the tiep tuc. Kiem tra ket noi hoac chay Setup.');
  // The autostart supervisor restarts on 1 (crash) but not when another copy runs or the PC isn't paired.
  process.exitCode = ['AGENT_ALREADY_RUNNING', 'NOT_PAIRED'].includes(e?.message) ? EXIT_NO_RESTART : 1;
});
