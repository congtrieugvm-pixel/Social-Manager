import type { Page } from 'playwright-core';
import type { Session, Job } from './browser.js';
import type { Operation } from './operation.js';
import { loginMessage } from './hide.js';
import { ensureCursor, glance, humanClick, idle, type Persona } from './human.js';

// "Lướt feed như người thật": open the For You feed and browse it with human timing — watch each
// video a random while, scroll to the next, and occasionally like — while a visible fake cursor
// moves with this account's own human hand (src/human.ts). No captions/URLs leave the machine; only counters + a short message.

export const FEED_URL = 'https://www.tiktok.com/foryou';
const LOGIN_WAIT_MS = 10 * 60 * 1000;

export interface FeedProgress {
  watched: number;
  liked: number;
  message: string;
  status?: 'completed' | 'stopped' | 'error';
  errorCode?: string;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const rand = (min: number, max: number) => min + Math.random() * (max - min);
const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(1e6, Math.round(v)) : 0);

/** Keep only counters + a short message off the machine. */
export function cleanFeed(raw: unknown): FeedProgress {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const status = ['completed', 'stopped', 'error'].includes(r.status as string) ? (r.status as FeedProgress['status']) : undefined;
  return { watched: int(r.watched), liked: int(r.liked),
    message: typeof r.message === 'string' ? r.message.slice(0, 300) : '',
    ...(status ? { status } : {}), ...(typeof r.errorCode === 'string' ? { errorCode: r.errorCode.slice(0, 40) } : {}) };
}

const onFeed = (page: Page) => { try { const u = new URL(page.url()); return u.hostname === 'www.tiktok.com' && !u.pathname.startsWith('/login'); } catch { return false; } };

/** Move to the like button (this account's hand) and click it. Returns true if a like control was found. */
async function likeCurrent(page: Page, persona: Persona): Promise<boolean> {
  const like = page.locator('[data-e2e="like-icon"], [data-e2e="browse-like-icon"]').first();
  if (!(await like.isVisible().catch(() => false))) return false;
  await humanClick(page, like, persona, { timeout: 4000 }).catch(() => {});
  await sleep(rand(400, 900));
  return true;
}

/** Go to the next video the way a person does: TikTok's web feed uses a "next" arrow button. */
async function nextVideo(page: Page, persona: Persona) {
  const next = page.locator('[data-e2e="feed-navigation-next"]').first();
  if (await next.isVisible().catch(() => false)) await humanClick(page, next, persona, { timeout: 4000 }).catch(() => {});
  else {
    await glance(page, persona);
    await page.mouse.wheel(0, rand(300, 600)).catch(() => {});
    await page.keyboard.press('ArrowDown').catch(() => {});
  }
  await sleep(rand(500, 1100));
}
async function waitForLogin(session: Session, operation: Operation, report: (p: FeedProgress) => void) {
  const deadline = Date.now() + LOGIN_WAIT_MS;
  let status = await session.inspect();
  while (status !== 'logged_in') {
    operation.check();
    if (status === 'closed' || Date.now() > deadline) throw new Error('FEED_MANUAL');
    report({ watched: 0, liked: 0, message: loginMessage(status, session.login) });
    await sleep(3000);
    status = await session.inspect();
  }
}

export async function browseFeed(session: Session, job: Job, operation: Operation, report: (p: FeedProgress) => void): Promise<FeedProgress> {
  operation.check();
  await waitForLogin(session, operation, report);
  const pages = session.context.pages().filter(p => !p.isClosed());
  const page = pages.find(p => onFeed(p)) ?? pages[0] ?? await session.context.newPage();
  await operation.own(() => page.close().catch(() => {}));
  try {
    await page.goto(FEED_URL, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    operation.check();
    await sleep(rand(1500, 3000));
    await ensureCursor(page);

    const durationMs = Math.min(60 * 60 * 1000, Math.max(30 * 1000, job.durationMs ?? 5 * 60 * 1000));
    const likeRate = Math.min(0.6, Math.max(0, job.likeRate ?? 0.15));
    const deadline = Date.now() + durationMs;
    let watched = 0, liked = 0;
    report({ watched, liked, message: 'Bắt đầu lướt feed…' });
    while (Date.now() < deadline) {
      operation.check();
      await ensureCursor(page); // re-inject after SPA navigations
      await idle(page, session.persona, rand(3500, 10000), () => operation.check()); // watch the video, hand wandering
      operation.check();
      if (Math.random() < likeRate) { if (await likeCurrent(page, session.persona)) liked++; }
      await nextVideo(page, session.persona);
      watched++;
      const left = Math.max(0, Math.round((deadline - Date.now()) / 1000));
      report({ watched, liked, message: `Đang lướt feed · đã xem ${watched}, tim ${liked} · còn ~${left}s` });
    }
    const done: FeedProgress = { watched, liked, message: `Hoàn tất: xem ${watched} video, thả tim ${liked}.`, status: 'completed' };
    report(done);
    return done;
  } catch (e) {
    if (e instanceof Error && e.message === 'INTERRUPTED') return { watched: 0, liked: 0, message: 'Đã dừng.', status: 'stopped' };
    throw e;
  }
}
