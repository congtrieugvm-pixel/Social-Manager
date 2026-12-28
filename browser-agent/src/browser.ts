import type { RewardsResult } from './rewards.js';
import { Camoufox, getRandomPreset } from 'camoufox';
import type { BrowserContext, Page } from 'playwright-core';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { root, siteKey, saveJson } from './storage.js';
import { navigateAccount, observe, onLoginProgress, registerAccount, signedInHandle, watchVerification, type LoginOutcome, type LoginStep, type MailCodeResolver } from './login.js';
import { personaFor, type Persona } from './human.js';
import { ensureMailAccess, pollTikTokCode } from './maillogin.js';
import { MAIL_CLIENT_ID, GRAPH_SCOPE, refreshTokens } from './mailauth.js';
import type { Operation } from './operation.js';

export const BROWSER_BUILD = 'official/158.0.1-beta.41';
/** Every browser window runs in English, whatever country its proxy is in. */
export const TIKTOK_LOCALE = 'en-US';
export interface MailLogin { email?: string; mailPassword?: string | null; recoveryEmail?: string | null; mailRefreshToken?: string | null; mailClientId?: string | null }
export interface Job extends MailLogin { id: string; kind: string; ownerId: number; expiresAt: number; accountId?: number; profileId?: string; username?: string; password?: string | null; twofa?: string | null; autofill?: boolean; register?: boolean; rename?: string; newPassword?: string | null; folder?: string; caption?: string; proxy?: { server: string; username?: string; password?: string } | null; reuse?: boolean; durationMs?: number; likeRate?: number; scheduleAt?: number; scheduleAts?: Array<number | null>; deleteAfter?: boolean; shared?: boolean; auto?: boolean; files?: string[]; file?: string }
/** A mailbox OAuth token captured during this login, to be stored on the account. */
export interface MailCapture { refreshToken: string; clientId: string }
export interface Report { step?: { name: string; detail?: string }; rename?: { handle: string }; password?: { handle: string }; rewards?: RewardsResult; jobId: string; profileId?: string; status?: string; done?: boolean; ip?: string; latency?: number; error?: string; mail?: MailCapture; twofaSecret?: string; hide?: { changed: number; skipped: number; scanned: number; message: string; status?: string; errorCode?: string }; feed?: { watched: number; liked: number; message: string; status?: string; errorCode?: string }; post?: { posted: number; total: number; error?: string; video?: number; step?: string; upload?: number }; handle?: string; login?: string; files?: Array<{ name: string; size: number }>; part?: number; total?: number; used?: number }
export interface Session { getMailCode?: MailCodeResolver; email?: string | null; pauseCodeWatch?: (paused: boolean) => void; context: BrowserContext; job: Job; persona: Persona; inspect: () => Promise<string>; close: () => Promise<void>; login?: LoginOutcome; mailCapture?: MailCapture; handle?: string }
/** The account's one window: every job works in its first open page, so no extra windows pop up
 *  (in Camoufox/Firefox a new page is a new window). A new page only if the window has none. */
export async function mainPage(context: BrowserContext): Promise<Page> {
  return context.pages().find(p => !p.isClosed?.()) ?? await context.newPage();
}
/** Check the proxy's exit IP — in `reuse` (the account's window) when given, else a throwaway page. */
export async function check(context: BrowserContext, reuse?: Page) {
  const page = reuse ?? await context.newPage();
  const start = Date.now();
  try {
    const res = await page.goto('https://api.ipify.org?format=json', { timeout: 30000 });
    if (!res?.ok()) throw new Error('PROXY_FAILED');
    const { ip } = await res.json();
    if (typeof ip !== 'string' || !isIP(ip)) throw new Error('PROXY_FAILED');
    return { ip, latency: Date.now() - start };
  } finally { if (!reuse) await page.close(); }
}
/** TikTok Studio only opens for a signed-in account (logged out, it redirects to /login). */
const onStudio = (url: string) => { try { const u = new URL(url); return u.hostname === 'www.tiktok.com' && u.pathname.startsWith('/tiktokstudio'); } catch { return false; } };
export async function checkProxy(job: Job, operation: Operation) {
  operation.check();
  if (!job.proxy) throw new Error('PROXY_FAILED');
  const browser = await Camoufox({ headless: true, browser: BROWSER_BUILD, proxy: job.proxy, geoip: true });
  try { await operation.own(() => browser.close()); operation.check(); return await check(await browser.newContext()); } finally { await browser.close(); }
}
export async function openSession(origin: string, job: Job, operation: Operation, onStep?: (step: LoginStep, detail?: string) => void): Promise<Session> {
  operation.check();
  if (!job.profileId || !/^[a-f0-9-]{36}$/.test(job.profileId)) throw new Error('PROFILE_BUSY');
  const dir = join(root, 'profiles', siteKey(origin, job.ownerId), job.profileId);
  await mkdir(dir, { recursive: true });
  const lock = join(dir, 'session.lock');
  // An abandoned marker requires manual recovery; never break a Firefox/profile lock.
  try { await writeFile(lock, JSON.stringify({ pid: process.pid }), { flag: 'wx' }); } catch { throw new Error('PROFILE_BUSY'); }
  let context: BrowserContext | undefined;
  let closed = false;
  try {
    const identityFile = join(dir, 'identity.json');
    let identity: { build: string; preset: Record<string, unknown> };
    try { identity = JSON.parse(await readFile(identityFile, 'utf8')); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      const preset = getRandomPreset('windows', '158');
      if (!preset) throw new Error('BROWSER_FAILED');
      identity = { build: BROWSER_BUILD, preset }; await saveJson(identityFile, identity);
    }
    if (identity.build !== BROWSER_BUILD) throw new Error('BROWSER_FAILED');
    const persona = personaFor(job.profileId);
    // geoip makes the timezone/location match the proxy IP, but it also switches the browser
    // language to the IP's country (Spanish on a Mexico IP, Korean on a Korea IP…), and the
    // login automation reads English text. An explicit locale overrides only the language.
    context = await Camoufox({ persistent_context: true, user_data_dir: join(dir, 'data'), browser: BROWSER_BUILD,
      fingerprint_preset: identity.preset, headless: false, proxy: job.proxy ?? undefined, geoip: job.proxy ? true : undefined,
      locale: TIKTOK_LOCALE,
      // Camoufox otherwise covers canvas readback with RANDOM data (the identity's GPU isn't this
      // PC's): TikTok Studio builds video covers and the "Edit cover" frames by reading a canvas,
      // so they came out as coloured stripes. Without the cover the pixels are right, and Firefox's
      // own canvas randomization still makes the canvas hash differ every session (verified), so
      // accounts on this PC are not linked by it.
      canvas_noise: false,
      // The page follows the real window size (not a fixed 1280x720), so the windows can be tiled
      // neatly on screen without cutting pages off. TikTok Studio keeps a 1280 px minimum layout and
      // scrolls instead, so the automation still finds its controls (verified at 944 and 624 px).
      noViewport: true,
      // Every cursor move (including Playwright's moves for clicks) follows a natural curved path;
      // how long a move may take is this account's own habit (src/human.ts), so accounts differ.
      humanize: persona.maxTime,
      // No "Open previous tabs?" bar after the agent was restarted: each window opens on TikTok itself.
      firefox_user_prefs: { 'browser.sessionstore.resume_from_crash': false, 'browser.startup.couldRestoreSession.count': -1, 'browser.sessionstore.max_resumed_crashes': 0 } });
    const ownedContext = context;
    ownedContext.on('close', () => { closed = true; void unlink(lock).catch(() => {}); });
    await operation.own(() => ownedContext.close());
    operation.check();
    // The account's one window: the proxy check and TikTok both run in it (no extra window).
    const page = await mainPage(context);
    // Each step of the login / sign-up is reported (the web shows it next to the account).
    if (onStep) onLoginProgress(page, onStep);
    // This request uses the browser's proxy. Failure never retries without a proxy.
    if (job.proxy) { onStep?.('proxy'); await check(context, page); }
    operation.check();
    // Preserve an authenticated profile's landing page. TikTok may abort the
    // requested login navigation while redirecting an already logged-in user.
    const loginCookies = await context.cookies('https://www.tiktok.com');
    const hasSession = loginCookies.some(cookie => ['sessionid', 'sessionid_ss', 'sid_tt'].includes(cookie.name));
    // No-2FA accounts: resolver that reads TikTok's emailed code from the Hotmail mailbox,
    // capturing a mailbox OAuth token the first time so later logins read online.
    const captured: { mail?: MailCapture } = {};
    // Held (in memory only) for as long as the window is open: the 2-step code is typed whenever
    // TikTok shows its box, also later and also when the user triggered it (watchVerification).
    // (2FA accounts too: TikTok's password reset always emails a code.)
    const mailAccount = job.autofill && job.email
      ? { email: job.email, mailPassword: job.mailPassword ?? null, recoveryEmail: job.recoveryEmail ?? null, refreshToken: job.mailRefreshToken ?? null, clientId: job.mailClientId ?? null }
      : null;
    const twofaKey = job.autofill ? job.twofa ?? null : null;
    let mailViaGraph = false;
    const mailCode = (stillRunning: () => void) => mailAccount
      ? (async (since: number) => {
          // A mailbox whose IMAP refused once is read through Graph from then on.
          const access = mailViaGraph && mailAccount.refreshToken && mailAccount.clientId
            ? { accessToken: (await refreshTokens(mailAccount.refreshToken, mailAccount.clientId, GRAPH_SCOPE)).accessToken, via: 'graph' as const, tokens: undefined }
            : await ensureMailAccess(context!, mailAccount, stillRunning);
          if (access.tokens?.refreshToken) { captured.mail = { refreshToken: access.tokens.refreshToken, clientId: mailAccount.clientId ?? MAIL_CLIENT_ID }; mailAccount.refreshToken = access.tokens.refreshToken; }
          const toGraph = mailAccount.refreshToken && mailAccount.clientId ? async () => (await refreshTokens(mailAccount.refreshToken!, mailAccount.clientId!, GRAPH_SCOPE)).accessToken : undefined;
          return pollTikTokCode(mailAccount.email, access.accessToken, since, stillRunning, undefined, access.via, undefined, toGraph, () => { mailViaGraph = true; });
        })
      : undefined;
    // Logging in: a 2FA account types its authenticator code, never an emailed one.
    const getMailCode = job.twofa ? undefined : mailCode(() => operation.check());
    // "Đăng ký tài khoản": a fresh profile on TikTok's sign-up form instead of a login.
    const registered = job.register ? await registerAccount(page, job.email ?? null, job.password ?? null, () => operation.check(), getMailCode) : null;
    const login: LoginOutcome = registered ?? await navigateAccount(page, hasSession, job.username!, job.password ?? null, !!job.autofill, () => operation.check(), job.twofa ?? null, getMailCode, job.email ?? null);
    operation.check();
    if (closed) throw new Error('INTERRUPTED');
    // TikTok says the saved password is wrong (for the username and the email): this window can't
    // sign in by itself — close it and say so (no point retrying with the same password).
    if (login.result === 'wrong_password') throw new Error('WRONG_PASSWORD');
    // We just signed in with THIS account's own credentials. If TikTok shows a different @handle
    // than the one saved (stale handle; the login went through the email), the saved one is wrong:
    // adopt the real handle so the identity checks pass, and report it so the web updates it.
    let handle: string | undefined;
    // A new account: its real @handle replaces the email it was saved under (reported to the web).
    if (registered?.handle) { handle = registered.handle; job.username = registered.handle; }
    else if (login.result === 'submitted') {
      const real = await signedInHandle(page, 20000).catch(() => null);
      if (real && real.toLowerCase() !== job.username!.replace(/^@/, '').toLowerCase()) { handle = real; job.username = real; }
    }
    job.password = null; job.twofa = null; job.mailPassword = null; job.mailRefreshToken = null;
    const activeContext = context;
    // Jobs work in this one window, often on TikTok Studio, which has no nav profile link to read.
    // Once this session has seen the right account, Studio (signed-in only; a logout lands on
    // /login) still counts as that account.
    let verified = false;
    const inspect = async () => {
      if (closed) return 'closed';
      const current = activeContext.pages().find(p => p.url().startsWith('https://www.tiktok.com/')) ?? page;
      const status = await observe(current, job.username!).catch(() => 'unverified');
      if (status === 'logged_in') verified = true;
      return status === 'unverified' && verified && onStudio(current.url()) ? 'logged_in' : status;
    };
    // Paused while a job drives a code form itself (password reset), so it never types there too.
    let watchPaused = false;
    const stopWatch = watchVerification(activeContext, twofaKey, mailCode(() => { if (closed) throw new Error('INTERRUPTED'); }), () => watchPaused);
    activeContext.on('close', stopWatch);
    return { context: activeContext, job, persona, login, mailCapture: captured.mail, handle, inspect,
      // Reads TikTok's emailed code for as long as the window is open (password reset, verification).
      getMailCode: mailCode(() => { if (closed) throw new Error('INTERRUPTED'); }), email: mailAccount?.email ?? null,
      pauseCodeWatch: (paused: boolean) => { watchPaused = paused; },
      close: async () => { stopWatch(); await activeContext.close(); await unlink(lock).catch(() => {}); } };
  } catch (e) {
    job.password = null; job.twofa = null; job.mailPassword = null; job.mailRefreshToken = null;
    // Retain marker if shutdown fails: reopening may corrupt an active profile.
    if (context) await context.close();
    await unlink(lock).catch(() => {});
    throw e;
  }
}
