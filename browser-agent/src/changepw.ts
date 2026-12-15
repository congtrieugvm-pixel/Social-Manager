import type { Page } from 'playwright-core';
import type { Operation } from './operation.js';
import { inEnglish, signedInHandle, type MailCodeResolver } from './login.js';

// "Đổi mật khẩu": TikTok's web settings have no password page, so this uses its "Reset password"
// form (calibrated read-only 2026-12-11): /login/email/forget-password — input[name=email],
// input[placeholder="Enter 6-digit code"], input[type=password], button[data-e2e=send-code-button],
// submit = "Log in". The page is only shown when signed out, so the window's TikTok cookies are
// cleared first; submitting the form sets the new password AND signs the window back in with it.
// The code is read from the mailbox (OAuth token or password). A CAPTCHA is left to the user.

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export const RESET_URL = inEnglish('https://www.tiktok.com/login/email/forget-password');
const CAPTCHA = 'iframe[src*="captcha"], [id*="captcha" i], [class*="captcha_verify" i], [class*="captcha-verify" i]';
const ERROR = /incorrect|expired|invalid|wrong|try again|too many|maximum number|not registered|doesn.t exist|same as|không đúng|hết hạn|thử lại|quá nhiều/i;
/** TikTok's password rule: 8–20 characters with letters, numbers and special characters. */
export const validPassword = (p: string) => p.length >= 8 && p.length <= 20 && /[A-Za-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9]/.test(p);

export interface PasswordDeps { getMailCode?: MailCodeResolver; onStep?: (text: string) => void }

/** Change the account's TikTok password through the reset form. Resolves to the @handle signed in
 *  afterwards. Throws PASSWORD_NO_MAIL (no way to read the emailed code), PASSWORD_FAILED (TikTok
 *  refused — the old password still works) or PASSWORD_UNKNOWN (submitted, no confirmation seen). */
export async function changePassword(page: Page, email: string, newPassword: string, expected: string, operation: Operation, deps: PasswordDeps = {}): Promise<string> {
  const step = (t: string) => { try { deps.onStep?.(t); } catch { /* reporting never breaks it */ } };
  if (!deps.getMailCode) throw new Error('PASSWORD_NO_MAIL');
  if (!email || !validPassword(newPassword)) throw new Error('PASSWORD_FAILED');
  operation.check();
  step('Đăng xuất để mở trang đặt lại mật khẩu');
  await page.context().clearCookies({ domain: /tiktok\.com$/ }).catch(() => page.context().clearCookies());
  await page.goto(RESET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  const mail = page.locator('input[name="email"]').first();
  await mail.waitFor({ state: 'visible', timeout: 45000 }).catch(() => { throw new Error('PASSWORD_FAILED'); });
  const code = page.locator('input[placeholder*="6-digit" i], input[placeholder*="code" i]').first();
  const pass = page.locator('input[type="password"]').first();
  const send = page.locator('button[data-e2e="send-code-button"]').first();
  const submit = page.locator('button[type="submit"]').first();
  const captcha = () => page.locator(CAPTCHA).first().isVisible().catch(() => false);
  const error = () => page.locator('form').getByText(ERROR).first().innerText({ timeout: 300 }).catch(() => null);
  const waitCaptcha = async () => { while (await captcha()) { operation.check(); step('Chờ bạn giải captcha'); await sleep(1500); } };

  step('Điền email');
  await mail.click({ timeout: 5000 }); await mail.press('Control+a'); await mail.press('Delete');
  await mail.pressSequentially(email, { delay: 40 + Math.random() * 50 });
  await sleep(600);
  // Send the code; a CAPTCHA may come first (the user solves it). Read the code from the mailbox,
  // asking again once if none arrives.
  let value: string | null = null;
  for (let attempt = 0; attempt < 2 && !value; attempt++) {
    operation.check();
    for (let i = 0; i < 20 && !(await send.isEnabled().catch(() => false)); i++) await sleep(500);
    const sentAt = Date.now();
    step(attempt ? 'Gửi lại mã' : 'Bấm Gửi mã');
    await send.click({ timeout: 10000 }).catch(() => {});
    await sleep(1500); await waitCaptcha();
    const refused = await error();
    if (refused && /too many|maximum|not registered|doesn.t exist|quá nhiều/i.test(refused)) throw new Error('PASSWORD_FAILED');
    step('Chờ mã email');
    value = await deps.getMailCode(sentAt).catch((e: unknown) => { if (e instanceof Error && e.message === 'INTERRUPTED') throw e; if (e instanceof Error && e.message === 'MAIL_TOKEN_DEAD') throw new Error('PASSWORD_NO_MAIL'); return null; });
  }
  if (!value) throw new Error('PASSWORD_FAILED');
  operation.check();
  step('Nhập mã và mật khẩu mới');
  await code.click({ timeout: 5000 }); await code.press('Control+a'); await code.press('Delete');
  await code.pressSequentially(value, { delay: 60 + Math.random() * 40 });
  await pass.click({ timeout: 5000 }); await pass.press('Control+a'); await pass.press('Delete');
  await pass.pressSequentially(newPassword, { delay: 50 + Math.random() * 50 });
  await sleep(800);
  for (let i = 0; i < 20 && !(await submit.isEnabled().catch(() => false)); i++) await sleep(500);
  if (!(await submit.isEnabled().catch(() => false))) throw new Error('PASSWORD_FAILED');
  operation.check();
  step('Bấm Lưu (Log in)');
  await submit.click({ timeout: 10000 });
  // From here the password may have changed: anything unclear is PASSWORD_UNKNOWN, not FAILED.
  const until = Date.now() + 180_000;
  while (Date.now() < until) {
    await sleep(1500);
    if (await captcha()) { step('Chờ bạn giải captcha'); continue; }
    if (!page.url().includes('/login')) {
      const handle = await signedInHandle(page, 20000).catch(() => null);
      if (handle) { step('Đã đổi mật khẩu'); return handle; }
      break;
    }
    const refused = await error();
    if (refused) throw new Error('PASSWORD_FAILED');
  }
  const handle = await signedInHandle(page, 5000).catch(() => null);
  if (handle && handle.toLowerCase() === expected.replace(/^@/, '').toLowerCase()) return handle;
  throw new Error('PASSWORD_UNKNOWN');
}
