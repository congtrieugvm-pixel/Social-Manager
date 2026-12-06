import type { Page } from 'playwright-core';
import type { Operation } from './operation.js';
import { inEnglish } from './login.js';

// "Đổi username": TikTok's Edit profile dialog (calibrated live 2026-12-06, read-only probe):
// button[data-e2e=edit-profile-entrance] opens it; input[placeholder="Username"]; TikTok checks the
// name as it is typed — "This username isn’t available. Please enter a new one." with Save disabled,
// or Save ([data-e2e=edit-profile-save]) enabled when the name is free. A taken name is retried with
// a few random digits. Done when TikTok shows the account under the new @handle.

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const UNAVAILABLE = /isn.t available|not available|already taken|không (có sẵn|khả dụng)|đã (có người|được) (dùng|sử dụng)/i;
const LIMITED = /once every \d+ days|can.?t change (your )?username|only change your username|30 days|30 ngày/i;
const CONFIRM = /^\s*(confirm|set username|change( username)?|ok|save|xác nhận|đổi|lưu)\s*$/i;
/** TikTok's rule: 2–24 letters, numbers, underscores and periods. */
export const validUsername = (name: string) => /^[A-Za-z0-9._]{2,24}$/.test(name) && !/^\.|\.$/.test(name);

/** The names to try: the wanted one, then the wanted one with 2–4 random digits (kept ≤ 24 chars). */
export function candidates(wanted: string, tries = 5): string[] {
  const out = [wanted];
  for (let i = 1; i < tries; i++) {
    const digits = String(Math.floor(Math.random() * 10 ** (2 + Math.min(2, i - 1)))).padStart(2, '0');
    out.push(wanted.slice(0, 24 - digits.length) + digits);
  }
  return [...new Set(out)].filter(validUsername);
}

/** Change the signed-in account's username. Resolves to the new @handle (what TikTok now shows);
 *  throws RENAME_TAKEN (every candidate taken), RENAME_LIMIT (TikTok allows a change only every
 *  30 days) or RENAME_FAILED. */
export async function renameAccount(page: Page, current: string, wanted: string, operation: Operation, onStep: (text: string) => void = () => {}): Promise<string> {
  if (!validUsername(wanted)) throw new Error('RENAME_FAILED');
  operation.check();
  onStep('Mở trang hồ sơ');
  await page.goto(inEnglish(`https://www.tiktok.com/@${encodeURIComponent(current.replace(/^@/, ''))}`), { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  const entrance = page.locator('[data-e2e="edit-profile-entrance"]').first();
  await entrance.waitFor({ state: 'visible', timeout: 30000 }).catch(() => { throw new Error('RENAME_FAILED'); });
  await sleep(800 + Math.random() * 800);
  await entrance.click({ timeout: 10000 });
  const box = page.locator('input[placeholder="Username"]').first();
  await box.waitFor({ state: 'visible', timeout: 20000 }).catch(() => { throw new Error('RENAME_FAILED'); });
  const save = page.locator('[data-e2e="edit-profile-save"]').first();
  const dialogText = () => page.locator('[data-e2e="edit-profile-save"]').locator('xpath=ancestor::*[.//input[@placeholder="Username"]][1]').first().innerText({ timeout: 1000 }).catch(() => '');
  if (LIMITED.test(await dialogText())) throw new Error('RENAME_LIMIT');
  let chosen: string | null = null;
  for (const name of candidates(wanted)) {
    operation.check();
    onStep(`Thử username @${name}`);
    await box.click({ timeout: 5000 });
    await box.press('Control+a'); await box.press('Delete');
    await box.pressSequentially(name, { delay: 60 + Math.random() * 50 });
    // TikTok checks availability as you type: Save turns on, or "isn’t available" shows.
    let verdict: 'free' | 'taken' | null = null;
    for (let i = 0; i < 16 && !verdict; i++) {
      await sleep(500);
      const text = await dialogText();
      if (UNAVAILABLE.test(text)) verdict = 'taken';
      else if (LIMITED.test(text)) throw new Error('RENAME_LIMIT');
      else if (await save.isEnabled().catch(() => false)) verdict = 'free';
    }
    if (verdict === 'free') { chosen = name; break; }
  }
  if (!chosen) {
    await page.locator('[data-e2e="edit-profile-cancel"]').first().click({ timeout: 3000 }).catch(() => {});
    throw new Error('RENAME_TAKEN');
  }
  operation.check();
  onStep(`Lưu username @${chosen}`);
  await save.click({ timeout: 10000 });
  // A confirmation may follow ("Set username?"); a 30-day limit may be announced instead.
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    await sleep(800);
    const dialog = page.locator('[role="dialog"], [class*="Modal" i]').filter({ hasNotText: 'Profile photo' }).first();
    const text = await dialog.innerText({ timeout: 500 }).catch(() => '');
    if (LIMITED.test(text)) throw new Error('RENAME_LIMIT');
    const confirm = dialog.getByRole('button', { name: CONFIRM }).first();
    if (text && await confirm.isVisible().catch(() => false)) await confirm.click({ timeout: 3000 }).catch(() => {});
    // Saved: the dialog is gone and TikTok shows the account under the new name.
    const open = await box.isVisible().catch(() => false);
    const href = await page.locator('a[data-e2e="nav-profile"]').first().getAttribute('href', { timeout: 500 }).catch(() => null);
    if (!open && (href?.includes(`/@${chosen}`) || page.url().includes(`/@${chosen}`))) { onStep(`Đã đổi thành @${chosen}`); return chosen; }
    if (!open && !href?.includes(`/@${current.replace(/^@/, '')}`) && href) { const now = href.match(/\/@([^/?#]+)/)?.[1]; if (now) return decodeURIComponent(now); }
  }
  // The dialog closed but the new name isn't visible yet: reload the profile to read it.
  await page.goto(inEnglish(`https://www.tiktok.com/@${chosen}`), { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await sleep(3000);
  const href = await page.locator('a[data-e2e="nav-profile"]').first().getAttribute('href', { timeout: 5000 }).catch(() => null);
  const now = href?.match(/\/@([^/?#]+)/)?.[1];
  if (now && decodeURIComponent(now).toLowerCase() === chosen.toLowerCase()) return chosen;
  throw new Error('RENAME_FAILED');
}
