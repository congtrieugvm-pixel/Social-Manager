import type { BrowserContext, Locator, Page } from 'playwright-core';
import { base32, totp, totpRemaining } from './totp.js';

export function identityStatus(actual: string | null, expected: string, challenge: boolean) {
  if (challenge) return 'needs_verification';
  if (!actual) return 'unverified';
  const clean = (s: string) => s.replace(/^@/, '').toLowerCase();
  return clean(actual) === clean(expected) ? 'logged_in' : 'wrong_account';
}
export async function observe(page: Page, expected: string): Promise<string> {
  // Only TikTok's current-user navigation is evidence; arbitrary profile links aren't.
  if (new URL(page.url()).hostname !== 'www.tiktok.com') return 'unverified';
  const challenge = await page.locator('iframe[src*="captcha"], [id*="captcha"], input[autocomplete="one-time-code"]').first().isVisible().catch(() => false);
  const href = await page.locator('[data-e2e="profile-icon"] a[href^="/@"], a[data-e2e="profile-icon"][href^="/@"], a[data-e2e="nav-profile"][href^="/@"]').first().getAttribute('href', { timeout: 1500 }).catch(() => null);
  return identityStatus(href?.match(/^\/@([^/?]+)/)?.[1] ?? null, expected, challenge);
}

/**
 * What happened to the saved-credentials login, so the web can say it instead
 * of a silent "waiting for login":
 *   logged_in   — the profile was already signed in as this account
 *   submitted   — filled and clicked Log in once; TikTok accepted (left the login page)
 *   pending     — clicked Log in; still on the login page without a visible error
 *   challenge   — TikTok asked for CAPTCHA / code
 *   rejected    — TikTok showed an error (see `error`)
 *   no_form     — the email login form never appeared
 *   no_password — no saved password, or autofill turned off
 *   wrong_account — the profile is signed in as someone else; left untouched
 *   wrong_password — TikTok said the password is wrong for every saved login name (the window closes)
 */
export interface LoginOutcome { result: 'logged_in' | 'submitted' | 'pending' | 'challenge' | 'rejected' | 'no_form' | 'no_password' | 'wrong_account' | 'wrong_password'; error?: string; via?: 'email'; tries?: number }

/** Ask TikTok for its English UI whatever the IP's country (the automation reads English text).
 *  Pairs with the browser-wide en-US locale set when the window is launched. */
export const inEnglish = (url: string) => url + (url.includes('?') ? '&' : '?') + 'lang=en';
const HOME_URL = inEnglish('https://www.tiktok.com/');
const LOGIN_URL = inEnglish('https://www.tiktok.com/login/phone-or-email/email');
const ERROR_TEXT = /incorrect|wrong|try again|too many|maximum number|doesn['’]t exist|not registered|sai|không đúng|không chính xác|thử lại|quá nhiều|không tồn tại/i;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const onLoginPage = (page: Page) => { try { return new URL(page.url()).pathname.startsWith('/login'); } catch { return false; } };
const captchaVisible = (page: Page) => page.locator('iframe[src*="captcha"], [id*="captcha"]').first().isVisible().catch(() => false);
// The 2-step verification code box (never the username/password fields).
const CODE_INPUT = ['input[autocomplete="one-time-code"]', 'input[placeholder*="code" i]', 'input[placeholder*="mã" i]', 'input[name*="code" i]', 'input[inputmode="numeric"]']
  .map(s => `${s}:not([name="username"]):not([type="password"])`).join(', ');
const codeInput = (page: Page) => page.locator(CODE_INPUT).first();
const AUTH_METHOD = /authenticator|ứng dụng xác thực|trình xác thực/i;
const SEND_CODE = /^\s*(send code|get code|send|gửi mã|nhận mã|gửi)\s*$/i;
// "Verify it's really you" dialog: the email option shows the masked address (p***1@hotmail.com).
const MASKED_EMAIL = /[^\s@]*\*{2,}[^\s@]*@\S+/;
const VERIFY_DIALOG = /verify it.?s really you|verify your identity|xác minh (đó là bạn|danh tính|rằng đó là bạn)/i;

/** First element of a locator that is actually visible (the login page keeps hidden copies). */
async function firstVisible(locator: Locator): Promise<Locator | null> {
  try {
    const all = await locator.all();
    for (const item of all.slice(0, 20)) if (await item.isVisible().catch(() => false)) return item;
  } catch { /* detached / unsupported: treat as not found */ }
  return null;
}

/** TikTok's cookie banner (first visit, mostly EU/KR IPs): accept all, like a person would. */
const ACCEPT_COOKIES = /^\s*(accept all( cookies)?|allow all( cookies)?|chấp nhận tất cả|cho phép tất cả)\s*$/i;
export async function acceptCookies(page: Page): Promise<boolean> {
  const button = await firstVisible(page.getByRole('button', { name: ACCEPT_COOKIES }));
  if (!button) return false;
  await button.click({ timeout: 3000 }).catch(() => {});
  return true;
}

/** Where the login / sign-up is right now, for the web ("Đang mở trình duyệt · Chờ mã email").
 *  The window's opener registers a sink for its page; the steps below report into it. */
export type LoginStep = 'proxy' | 'session' | 'login' | 'captcha' | 'code_wait' | 'code_resend' | 'code_typed' | 'code_none' | 'terms' | 'rejected' | 'retry_wait'
  | 'signup' | 'birthday' | 'fill' | 'send_code' | 'next' | 'username' | 'signed_in';
const progressSinks = new WeakMap<Page, (step: LoginStep, detail?: string) => void>();
export function onLoginProgress(page: Page, sink: (step: LoginStep, detail?: string) => void) { progressSinks.set(page, sink); }
const step = (page: Page, name: LoginStep, detail?: string) => { try { progressSinks.get(page)?.(name, detail); } catch { /* reporting never breaks a login */ } };

/** TikTok's "Terms and Conditions" consent page (Korea and other regions, at sign-up or the first
 *  login): tick "Agree to all", then Continue. True if the page was there. */
export async function acceptTerms(page: Page): Promise<boolean> {
  const all = await firstVisible(page.getByText(/^\s*(agree to all|đồng ý tất cả)\s*$/i));
  if (!all) return false;
  step(page, 'terms');
  const go = page.getByRole('button', { name: /^\s*(continue|tiếp tục|agree|đồng ý)\s*$/i }).first();
  if (!(await go.isEnabled().catch(() => false))) { await all.click({ timeout: 3000 }).catch(() => {}); await sleep(700); }
  if (await go.isEnabled().catch(() => false)) await go.click({ timeout: 3000 }).catch(() => {});
  return true;
}

/** The email row of the verify dialog — never the "Email" tab of the login form behind it. */
async function emailMethod(page: Page): Promise<Locator | null> {
  const masked = await firstVisible(page.getByText(MASKED_EMAIL));
  if (masked) return masked;
  // Fallback: an "Email" option inside the verify dialog only.
  const dialog = await firstVisible(page.locator('[role="dialog"], [class*="modal" i], [class*="Modal"]').filter({ hasText: VERIFY_DIALOG }));
  return dialog ? firstVisible(dialog.getByText(/^\s*(email|e-mail|thư điện tử)\s*$/i)) : null;
}
const nextButton = (page: Page) => page.getByRole('button', { name: /^\s*(next|verify|submit|continue|confirm|log in|tiếp|tiếp tục|xác minh|xác nhận|gửi|đăng nhập)\s*$/i }).first();

async function loginError(page: Page): Promise<string | null> {
  const text = await page.locator('form').getByText(ERROR_TEXT).first().innerText({ timeout: 300 }).catch(() => null);
  return text ? text.trim().replace(/\s+/g, ' ').slice(0, 160) : null;
}

/** Reads the emailed TikTok code for an account with no 2FA. `since` = when Log in was clicked. */
export type MailCodeResolver = (since: number) => Promise<string | null>;

/** Fill the saved username/password and press Log in at most once. Never retries a submission. */
export async function fillOnce(page: Page, username: string, password: string | null, check = () => {}, twofa: string | null = null, getMailCode?: MailCodeResolver): Promise<LoginOutcome> {
  check();
  if (!password) return { result: 'no_password' };
  if (new URL(page.url()).hostname !== 'www.tiktok.com') return { result: 'no_form' };
  await acceptCookies(page).catch(() => false);
  const user = page.locator('input[name="username"]');
  const pass = page.locator('input[type="password"]');
  const submit = page.locator('button[data-e2e="login-button"]');
  // The form can render late on slow connections/proxies: wait for it instead of checking once.
  // Strict locator: several matches (an ambiguous form) also end up as "no_form".
  // Over a proxy shared by many windows it can take well over 20 s: wait longer, then reload the
  // login page once before giving up (seen live: form appeared after the run had given up).
  let ready = await user.waitFor({ state: 'visible', timeout: 30000 }).then(() => true, () => false);
  if (!ready) {
    check();
    await Promise.resolve().then(() => page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 })).catch(() => {});
    ready = await user.waitFor({ state: 'visible', timeout: 30000 }).then(() => true, () => false);
  }
  check();
  if (!ready || await user.count() !== 1 || await pass.count() !== 1 || await submit.count() !== 1 || !(await pass.isVisible())) return { result: 'no_form' };
  // TikTok enables Log in only after React sees both values.
  const enabled = async (ms: number) => {
    for (let i = 0; i * 200 < ms; i++) { if (await submit.isEnabled().catch(() => false)) return true; await sleep(200); check(); }
    return submit.isEnabled().catch(() => false);
  };
  // 1) Fast path: set the values directly.
  await user.fill(username); check(); await pass.fill(password); check();
  if (!(await enabled(2000))) {
    // 2) In a visible window TikTok's React may ignore programmatic values: clear and type like a person.
    for (const [field, value] of [[user, username], [pass, password]] as const) {
      await field.click({ timeout: 5000 }); check();
      await field.press('Control+a'); await field.press('Delete'); check();
      await field.pressSequentially(value, { delay: 45 }); check();
    }
    await pass.press('Tab').catch(() => {});
  }
  if (!(await enabled(5000))) {
    const userLen = (await user.inputValue().catch(() => '')).length;
    const passLen = (await pass.inputValue().catch(() => '')).length;
    return { result: 'no_form', error: `Nút Log in không bật sau khi điền (ô tài khoản ${userLen}/${username.length} ký tự, mật khẩu ${passLen}/${password.length})` };
  }
  check();
  await submit.click({ timeout: 5000 });
  // Watch the result: a CAPTCHA (wait for the person, up to 5 min), the 2-step code
  // (typed from the saved 2FA secret, once), leaving the login page = accepted, or an error.
  const started = Date.now();
  let deadline = started + 20000, codeSent = false, methodTries = 0, sendClicked = false;
  while (Date.now() < deadline) {
    await sleep(500); check();
    if (await captchaVisible(page)) { step(page, 'captcha'); deadline = Math.max(deadline, Math.min(started + 300000, Date.now() + 20000)); continue; }
    if (await acceptTerms(page)) { deadline = Math.max(deadline, Date.now() + 20000); continue; }
    const code = codeInput(page);
    if (await code.isVisible().catch(() => false)) {
      if (codeSent) continue;
      let value: string | null = null;
      if (twofa) {
        const key = base32(twofa);
        if (!key) return { result: 'challenge', error: 'Khoá 2FA đã lưu không đúng định dạng (cần chuỗi base32 của ứng dụng xác thực)' };
        if (totpRemaining() < 6000) await sleep(totpRemaining() + 500); // don't type a code that expires mid-typing
        value = totp(key);
      } else if (getMailCode) {
        // No 2FA: TikTok emailed the code ("Verify identity"). Read it from the mailbox; if none
        // arrived in ~90 s, press "Resend code" once and wait again.
        step(page, 'code_wait');
        value = await getMailCode(started).catch((e: unknown) => { if (e instanceof Error && e.message === 'INTERRUPTED') throw e; return null; });
        if (!value) {
          const resend = await firstVisible(page.getByText(/^\s*(resend code|gửi lại mã)\s*$/i));
          if (resend) {
            step(page, 'code_resend');
            const again = Date.now();
            await resend.click({ timeout: 5000 }).catch(() => {});
            value = await getMailCode(again).catch((e: unknown) => { if (e instanceof Error && e.message === 'INTERRUPTED') throw e; return null; });
          }
        }
        if (!value) { step(page, 'code_none'); return { result: 'challenge', error: 'Không lấy được mã TikTok gửi qua email. Kiểm tra hộp thư/khôi phục rồi nhập tay.' }; }
      } else return { result: 'challenge', error: 'TikTok hỏi mã xác minh nhưng tài khoản chưa có 2FA và chưa cấu hình đọc mã email' };
      check();
      await code.click({ timeout: 5000 }); await code.press('Control+a'); await code.press('Delete');
      await code.pressSequentially(value, { delay: 60 }); check();
      step(page, 'code_typed', value.slice(0, 2) + '••••');
      await sleep(800);
      const next = nextButton(page);
      if (await code.isVisible().catch(() => false)) {
        if (await next.isVisible().catch(() => false) && await next.isEnabled().catch(() => false)) await next.click({ timeout: 5000 }).catch(() => {});
        else await code.press('Enter').catch(() => {});
      }
      codeSent = true; deadline = Date.now() + 25000;
      continue;
    }
    // TikTok may first ask "Verify it's really you": pick authenticator (2FA) or the email row (no 2FA).
    // Retried a few times: a click that lands on the wrong element must not end the attempt.
    if (methodTries < 4 && (twofa || getMailCode)) {
      const method = twofa ? await firstVisible(page.getByText(AUTH_METHOD)) : await emailMethod(page);
      if (method) {
        methodTries++;
        await method.click({ timeout: 5000 }).catch(() => {});
        await sleep(1200);
        const next = nextButton(page);
        if (await next.isVisible().catch(() => false) && await next.isEnabled().catch(() => false)) await next.click({ timeout: 5000 }).catch(() => {});
        deadline = Math.max(deadline, Date.now() + 25000);
        continue;
      }
    }
    // Some flows show a "Send code" button before the code box.
    if (!sendClicked && !twofa && getMailCode) {
      const send = await firstVisible(page.getByRole('button', { name: SEND_CODE }));
      if (send && await send.isEnabled().catch(() => false)) {
        sendClicked = true;
        await send.click({ timeout: 5000 }).catch(() => {});
        deadline = Math.max(deadline, Date.now() + 25000);
        continue;
      }
    }
    if (!onLoginPage(page)) return { result: 'submitted' };
    const error = await loginError(page);
    if (error) return { result: 'rejected', error };
  }
  if (codeSent) return { result: 'challenge', error: twofa ? 'Đã nhập mã 2FA nhưng TikTok chưa chấp nhận (kiểm tra khoá 2FA đã lưu)' : 'Đã nhập mã email nhưng TikTok chưa chấp nhận (có thể mã cũ/hết hạn)' };
  if (await captchaVisible(page)) return { result: 'challenge' };
  return { result: 'pending' };
}

/** TikTok's answer when the typed username is not an account (old/changed @handle). */
const MISSING_ACCOUNT = /doesn['’]t exist|not registered|không tồn tại|no existe/i;

/** Log in with the saved username; if TikTok says that account doesn't exist (bought accounts
 *  often have a stale @handle saved) and an email is saved, retry ONCE with the email — the
 *  email/username box accepts both. The second try is the only extra submission. */
export async function fillWithFallback(page: Page, username: string, email: string | null, password: string | null, check = () => {}, twofa: string | null = null, getMailCode?: MailCodeResolver): Promise<LoginOutcome> {
  const first = await fillOnce(page, username, password, check, twofa, getMailCode);
  if (first.result !== 'rejected' || !email || email.trim().toLowerCase() === username.trim().toLowerCase() || !MISSING_ACCOUNT.test(first.error ?? '')) return first;
  check();
  return { ...(await fillOnce(page, email.trim(), password, check, twofa, getMailCode)), via: 'email' };
}

/** TikTok saying the password is wrong ("Incorrect account or password", "doesn't match our records"). */
export const WRONG_PASSWORD = /incorrect (account or )?password|password (is )?(incorrect|wrong)|wrong password|doesn['’]t match our records|sai mật khẩu|mật khẩu (không đúng|không chính xác|sai)|tài khoản hoặc mật khẩu không (đúng|chính xác)|contraseña incorrecta/i;
/** TikTok asking to slow down. */
const RATE_LIMITED = /too many|maximum number|try again later|quá nhiều|thử lại sau/i;

export interface LoginLoopOptions {
  /** Give up after this long (the window stays open for a manual login). */
  totalMs?: number;
  maxTries?: number;
  /** Pause before try n (n ≥ 1); `limited` = TikTok asked to slow down. */
  pause?: (n: number, limited: boolean) => number;
}
const defaultPause = (n: number, limited: boolean) => limited ? 60_000 + Math.random() * 60_000 : Math.min(30_000, 6_000 + n * 4_000) + Math.random() * 4_000;

/** Keep logging in until TikTok lets us in: each try alternates the login name between the saved
 *  username and the saved email, on a fresh login form, pressing Log in again. Stops when signed
 *  in; when TikTok says the PASSWORD is wrong for every login name ('wrong_password', the caller
 *  closes the window); with no saved password; or after the time/try limit. Paced (longer when
 *  TikTok says "too many attempts") so the IP is not flagged. */
export async function loginUntilDone(page: Page, username: string, email: string | null, password: string | null, check = () => {}, twofa: string | null = null, getMailCode?: MailCodeResolver, options: LoginLoopOptions = {}): Promise<LoginOutcome> {
  if (!password) return { result: 'no_password' };
  const names = [username.trim().replace(/^@/, '')];
  if (email && email.trim() && email.trim().toLowerCase() !== names[0].toLowerCase()) names.push(email.trim());
  const end = Date.now() + (options.totalMs ?? 12 * 60_000), maxTries = options.maxTries ?? 30, pause = options.pause ?? defaultPause;
  const wrong = new Set<string>();
  let last: LoginOutcome = { result: 'pending' }, limited = false, n = 0;
  for (; n < maxTries && Date.now() < end; n++) {
    check();
    const left = names.filter(name => !wrong.has(name));
    if (!left.length) break;
    const name = left[n % left.length];
    if (n > 0) {
      const wait = pause(n, limited);
      step(page, 'retry_wait', `${Math.round(wait / 1000)}s`);
      await sleep(wait); check();
      // A fresh form for every try (TikTok may also have let the last one in meanwhile).
      await page.goto(LOGIN_URL, { timeout: 45000, waitUntil: 'domcontentloaded' }).catch(() => {});
      check(); await sleep(1500);
      if (!onLoginPage(page) && (await signedInAs(page, username, 4000)) === 'logged_in') return { result: 'logged_in', tries: n };
    }
    if (!onLoginPage(page)) { last = { result: 'no_form', error: 'TikTok không mở trang đăng nhập (bị chuyển sang trang khác).' }; continue; }
    step(page, 'login', `lần ${n + 1} · bằng ${name === names[0] ? 'username' : 'email'}`);
    const out = await fillOnce(page, name, password, check, twofa, getMailCode).catch((e: unknown): LoginOutcome => {
      if (e instanceof Error && e.message === 'INTERRUPTED') throw e;
      return { result: 'no_form', error: 'Lỗi khi điền form đăng nhập' };
    });
    last = { ...out, ...(name !== names[0] ? { via: 'email' as const } : {}), tries: n + 1 };
    if (out.result === 'rejected' && out.error) step(page, 'rejected', out.error.slice(0, 100));
    if (out.result === 'submitted' || out.result === 'logged_in' || out.result === 'no_password') return last;
    limited = out.result === 'rejected' && RATE_LIMITED.test(out.error ?? '');
    if (out.result === 'rejected' && WRONG_PASSWORD.test(out.error ?? '')) wrong.add(name);
  }
  if (names.every(name => wrong.has(name))) return { result: 'wrong_password', error: last.error, tries: n };
  return last;
}

// "Verification code" screens: the code box must sit next to text like this (a bare numeric input
// elsewhere on TikTok — Studio, search — is never typed into).
const CODE_CONTEXT = /verification code|verify|2-step|two-step|authenticator|6-digit|enter (the )?code|security code|mã xác (minh|thực)|xác minh|xác thực (2|hai) bước|nhập mã/i;

/** For the whole life of a window: whenever TikTok shows a 2-step verification code box — after an
 *  automated login or after the user clicked something themselves — type the current code from the
 *  saved 2FA key (or the code TikTok emailed, for accounts without 2FA) and submit it. Uses the
 *  keyboard and DOM clicks only (never the mouse, which a running job may be using). The same code
 *  is never typed twice; a rejected one is retried with the next 30-second code. Returns stop(). */
export function watchVerification(context: BrowserContext, twofa: string | null, getMailCode?: MailCodeResolver, paused: () => boolean = () => false, everyMs = 1500): () => void {
  const key = twofa ? base32(twofa) : null;
  if (!key && !getMailCode) return () => {};
  let stopped = false, busy = false, lastValue = '', mailSince = 0;
  const tick = async () => {
    if (stopped || busy || paused()) return;
    busy = true;
    try {
      for (const page of context.pages()) {
        if (page.isClosed()) continue;
        if (await acceptTerms(page)) continue;
        const box = await firstVisible(page.locator(CODE_INPUT));
        if (!box) { mailSince = 0; continue; }
        const near = await firstVisible(page.getByText(CODE_CONTEXT)) || (await box.getAttribute('autocomplete').catch(() => null)) === 'one-time-code';
        if (!near) continue;
        let value: string | null = null;
        if (key) {
          if (totpRemaining() < 4000) await sleep(totpRemaining() + 400); // a code that expires mid-typing is refused
          value = totp(key);
        } else if (getMailCode) {
          if (!mailSince) mailSince = Date.now() - 120_000; // the email was sent when the box appeared
          value = await getMailCode(mailSince).catch(() => null);
        }
        if (!value || value === lastValue || stopped) continue;
        const typed = await box.inputValue().catch(() => '');
        if (typed === value) { lastValue = value; continue; }
        await box.focus().catch(() => {});
        await box.press('Control+a').catch(() => {}); await box.press('Delete').catch(() => {});
        await box.pressSequentially(value, { delay: 60 }).catch(() => {});
        lastValue = value; step(page, 'code_typed', value.slice(0, 2) + '••••');
        await sleep(800);
        if (await box.isVisible().catch(() => false)) {
          const next = nextButton(page);
          if (await next.isVisible().catch(() => false) && await next.isEnabled().catch(() => false)) await next.evaluate((b: HTMLElement) => b.click()).catch(() => {});
          else await box.press('Enter').catch(() => {});
        }
      }
    } catch { /* page navigating / closed */ }
    finally { busy = false; }
  };
  const timer = setInterval(() => { void tick(); }, everyMs);
  return () => { stopped = true; clearInterval(timer); };
}

/** TikTok's sign-up form, the email way. */
export const SIGNUP_URL = inEnglish('https://www.tiktok.com/signup/phone-or-email/email');
const onSignupPage = (page: Page) => { try { return new URL(page.url()).pathname.startsWith('/signup'); } catch { return false; } };
/** "Đăng ký tài khoản": fill and drive TikTok's email sign-up form; the USER solves the CAPTCHA.
 *  Calibrated on the live form (2026-12-02): email input[name=email], password input[type=password],
 *  code input[placeholder="Enter 6-digit code"], button[data-e2e=send-code-button], Next =
 *  button[type=submit], birthday = 3 [role=combobox] (aria-label Month/Day/Year) whose options are
 *  #Month-options-item-N etc. A phone form (TikTok picks it by IP) is switched to email first.
 *  Each pass looks at what the page shows and does the next step; while a CAPTCHA is on screen it
 *  does nothing (the user solves it). The code TikTok emails is read from the mailbox (OAuth token
 *  or password) and typed; "Create username" is skipped. Done when a signed-in @handle shows. */
export async function registerAccount(page: Page, email: string | null, password: string | null, check = () => {}, getMailCode?: MailCodeResolver, waitMs = 30 * 60_000, everyMs = 1500): Promise<LoginOutcome & { handle?: string }> {
  step(page, 'signup');
  await page.goto(SIGNUP_URL, { timeout: 45000, waitUntil: 'domcontentloaded' }).catch(() => {});
  check();
  const end = Date.now() + waitMs;
  const birthday = randomBirthday();
  let sentAt = 0, typedCode = '', nextAt = 0;
  while (Date.now() < end) {
    check();
    const handle = await page.locator('[data-e2e="profile-icon"] a[href^="/@"], a[data-e2e="profile-icon"][href^="/@"], a[data-e2e="nav-profile"][href^="/@"]').first().getAttribute('href', { timeout: 800 }).catch(() => null);
    const found = handle?.match(/^\/@([^/?#]+)/)?.[1];
    if (found) { step(page, 'signed_in', '@' + decodeURIComponent(found)); return { result: 'submitted', handle: decodeURIComponent(found) }; }
    // The CAPTCHA is the user's: touch nothing while it is up.
    if (await signupCaptcha(page)) { step(page, 'captcha'); await sleep(everyMs); continue; }
    try {
      await signupStep(page, { email, password, birthday, getMailCode, check,
        sent: () => sentAt, markSent: () => { sentAt = Date.now(); typedCode = ''; },
        typed: () => typedCode, markTyped: (c: string) => { typedCode = c; },
        next: () => nextAt, markNext: () => { nextAt = Date.now(); } });
    } catch (e) {
      if (e instanceof Error && e.message === 'INTERRUPTED') throw e;
      // TikTok won't take this email (already registered…): stop, the window stays open.
      if (e instanceof Error && e.message.startsWith('REGISTER:')) return { result: 'rejected', error: e.message.slice('REGISTER:'.length) };
      // Anything else (a click that missed, the page re-rendering): next pass tries again.
    }
    await sleep(everyMs);
  }
  return { result: 'pending', error: 'Chưa hoàn tất đăng ký (cửa sổ vẫn mở để làm tiếp)' };
}
const SIGNUP_CAPTCHA = 'iframe[src*="captcha"], [id*="captcha" i], [class*="captcha_verify" i], [class*="captcha-verify" i]';
const signupCaptcha = (page: Page) => page.locator(SIGNUP_CAPTCHA).first().isVisible().catch(() => false);
/** An adult birthday (20–35 years old), the same for every try of one account. */
function randomBirthday() {
  const year = new Date().getFullYear() - 20 - Math.floor(Math.random() * 16);
  return { month: 1 + Math.floor(Math.random() * 12), day: 1 + Math.floor(Math.random() * 28), year };
}
/** TikTok refusing this email for good (no point in pressing on). */
const EMAIL_TAKEN = /already (registered|taken|in use|been used)|đã được (đăng ký|sử dụng)/i;
interface SignupState {
  email: string | null; password: string | null; birthday: { month: number; day: number; year: number };
  getMailCode?: MailCodeResolver; check: () => void;
  sent: () => number; markSent: () => void; typed: () => string; markTyped: (code: string) => void; next: () => number; markNext: () => void;
}
/** One step of the sign-up, depending on what the page shows now. */
async function signupStep(page: Page, s: SignupState) {
  if (await acceptCookies(page)) return;
  if (await acceptTerms(page)) return;
  // After "Next": the optional "Create username" step — skip it (TikTok keeps a generated one).
  const skip = await firstVisible(page.getByRole('button', { name: /^\s*(skip|bỏ qua)\s*$/i }));
  if (skip) { step(page, 'username'); await skip.click({ timeout: 5000 }); return; }
  if (!onSignupPage(page)) return;
  const emailBox = await firstVisible(page.locator('input[name="email"]'));
  if (!emailBox) {
    // TikTok opened the phone form (it picks one by IP): switch to email.
    const toEmail = await firstVisible(page.getByText(/^\s*sign up with email\s*$/i));
    if (toEmail) await toEmail.click({ timeout: 5000 });
    return;
  }
  const error = await page.locator('form').getByText(ERROR_TEXT).first().innerText({ timeout: 300 }).catch(() => null);
  if (error && EMAIL_TAKEN.test(error)) throw new Error('REGISTER:' + error.trim().slice(0, 160));
  // Birthday: each of Month / Day / Year still showing its placeholder gets its value.
  const parts: Array<[string, number, (v: number) => string]> = [
    ['Month', s.birthday.month - 1, v => `#Month-options-item-${v}`],
    ['Day', s.birthday.day - 1, v => `#Day-options-item-${v}`],
    ['Year', s.birthday.year, v => `[id^="Year-options-item-"]:text-is("${v}")`],
  ];
  for (const [label, value, option] of parts) {
    const box = page.locator(`[role="combobox"][aria-label^="${label}"]`).first();
    if (!(await box.isVisible().catch(() => false))) continue;
    if ((await box.innerText().catch(() => label)).trim() !== label) continue; // already chosen
    step(page, 'birthday');
    await box.click({ timeout: 5000 }); await sleep(500 + Math.random() * 400); s.check();
    const item = page.locator(option(value)).first();
    await item.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    await item.click({ timeout: 5000 }); await sleep(400 + Math.random() * 400);
    return; // one thing per pass: the page re-renders
  }
  // Email and password, typed like a person (each only if still empty).
  const passBox = await firstVisible(page.locator('input[type="password"]'));
  for (const [box, value] of [[emailBox, s.email], [passBox, s.password]] as const) {
    if (!box || !value || (await box.inputValue().catch(() => ''))) continue;
    step(page, 'fill');
    await box.click({ timeout: 5000 });
    await box.pressSequentially(value, { delay: 40 + Math.random() * 50 });
    await sleep(300); return;
  }
  const codeBox = await firstVisible(page.locator('input[placeholder*="6-digit" i], input[placeholder*="code" i]'));
  const send = page.locator('button[data-e2e="send-code-button"]').first();
  const typed = codeBox ? await codeBox.inputValue().catch(() => '') : '';
  // Ask for the code (again after 3 minutes without one).
  if (!/^\d{6}$/.test(typed) && (!s.sent() || Date.now() - s.sent() > 180_000) && await send.isEnabled().catch(() => false)) {
    step(page, 'send_code'); await send.click({ timeout: 5000 }); s.markSent(); return;
  }
  // The code TikTok emailed: read it and type it.
  if (s.sent() && codeBox && !/^\d{6}$/.test(typed) && s.getMailCode) {
    step(page, 'code_wait');
    const code = await s.getMailCode(s.sent()).catch((e: unknown) => {
      if (e instanceof Error && e.message === 'INTERRUPTED') throw e;
      if (e instanceof Error && e.message === 'MAIL_TOKEN_DEAD') throw new Error('REGISTER:Token OAuth của mail không dùng được (hết hạn hoặc bị thu hồi) — không đọc được mã');
      return null;
    });
    s.check();
    if (code && code !== s.typed() && !(await signupCaptcha(page))) {
      await codeBox.click({ timeout: 5000 }); await codeBox.press('Control+a').catch(() => {}); await codeBox.press('Delete').catch(() => {});
      await codeBox.pressSequentially(code, { delay: 60 + Math.random() * 40 }); s.markTyped(code); step(page, 'code_typed', code.slice(0, 2) + '••••');
    }
    return;
  }
  // All filled: Next (again if nothing happened for a while).
  const next = page.locator('button[type="submit"]').first();
  if (/^\d{6}$/.test(typed) && (!s.next() || Date.now() - s.next() > 25_000) && await next.isEnabled().catch(() => false)) {
    step(page, 'next'); await next.click({ timeout: 5000 }); s.markNext();
  }
}
/** The @handle TikTok shows as signed in (nav profile link), or null if none within `ms`. */
export async function signedInHandle(page: Page, ms: number): Promise<string | null> {
  const end = Date.now() + ms;
  do {
    const href = await page.locator('[data-e2e="profile-icon"] a[href^="/@"], a[data-e2e="profile-icon"][href^="/@"], a[data-e2e="nav-profile"][href^="/@"]').first().getAttribute('href', { timeout: 1500 }).catch(() => null);
    const handle = href?.match(/^\/@([^/?#]+)/)?.[1];
    if (handle) return decodeURIComponent(handle);
    await sleep(1000);
  } while (Date.now() < end);
  return null;
}

/** Poll the page for proof of the signed-in account (the nav can render a few seconds late). */
async function signedInAs(page: Page, username: string, ms: number) {
  const end = Date.now() + ms;
  let status = await observe(page, username).catch(() => 'unverified');
  while (status === 'unverified' && Date.now() < end) { await sleep(1000); status = await observe(page, username).catch(() => 'unverified'); }
  return status;
}

/** Let a page finish its own client-side redirects (TikTok's home page sends logged-out
 *  visitors on to /explore a moment after it loads). */
async function settle(page: Page) {
  try { await page.waitForLoadState('load', { timeout: 10000 }); } catch { /* slow proxy, or not supported */ }
  await sleep(1500);
}

export async function navigateAccount(page: Page, hasSession: boolean, username: string, password: string | null, autofill: boolean, check = () => {}, twofa: string | null = null, getMailCode?: MailCodeResolver, email: string | null = null): Promise<LoginOutcome> {
  // A session cookie alone isn't proof: expired/revoked sessions keep their cookies, so open
  // TikTok and look for the signed-in account. Without a session there is nothing to check:
  // go straight to the login form (visiting home first let its redirect to /explore abort the
  // login navigation, which left the window on /explore with no form).
  if (hasSession) {
    step(page, 'session');
    await page.goto(HOME_URL, { timeout: 45000, waitUntil: 'domcontentloaded' }).catch(() => {});
    check();
    const status = await signedInAs(page, username, 8000);
    check();
    if (status === 'logged_in') return { result: 'logged_in' };
    if (status === 'wrong_account') return { result: 'wrong_account' };
    if (status === 'needs_verification') return { result: 'challenge' };
    if (autofill) await settle(page);
  }
  if (!autofill) return { result: 'no_password' };
  // Retry: a redirect still in flight can abort the navigation to the login page.
  for (let attempt = 0; attempt < 3 && !onLoginPage(page); attempt++) {
    await page.goto(LOGIN_URL, { timeout: 45000, waitUntil: 'domcontentloaded' }).catch(() => {});
    check();
    await sleep(1500);
    if (onLoginPage(page)) break;
    // TikTok sends an already signed-in profile away from /login.
    if ((await signedInAs(page, username, 3000)) === 'logged_in') return { result: 'logged_in' };
    await settle(page);
  }
  if (!onLoginPage(page)) return { result: 'no_form', error: 'TikTok không mở trang đăng nhập (bị chuyển sang trang khác). IP proxy có thể đang bị TikTok giới hạn đăng nhập — đợi một lúc rồi thử lại.' };
  // Keep trying (username and email in turn) until TikTok lets us in; a wrong password stops it.
  return loginUntilDone(page, username, email, password, check, twofa, getMailCode, loginOptions);
}
/** Tests shorten the pauses. */
let loginOptions: LoginLoopOptions = {};
export function setLoginOptions(o: LoginLoopOptions) { loginOptions = o; }
