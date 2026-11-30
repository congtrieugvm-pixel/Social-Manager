import type { Page } from 'playwright-core';
import { createHash } from 'node:crypto';

// Human-like mouse for every browser feature. Each account has its own "hand" (a persona derived
// from its profile id: how long a move takes, where the hand rests, how often and how far it
// drifts, how long it hovers before a click), and every move is also randomized, so two accounts
// never move the same way and one account never repeats itself exactly. Camoufox's `humanize`
// turns each move into a natural curved path (with the persona's max time), including the moves
// Playwright makes for clicks; this module adds the idle movement a person makes while waiting.
// Never used while the window waits for a login: the user may be solving a CAPTCHA by hand.

export interface Persona {
  /** Longest time one cursor move takes, in seconds (Camoufox humanize). */
  maxTime: number;
  /** Where the hand rests, as a fraction of the window, and how widely it roams around it. */
  restX: number; restY: number; spread: number;
  /** Pause between idle moves (ms). */
  idleMin: number; idleMax: number;
  /** Chance an idle move is a small drift near the cursor rather than a move across the page. */
  drift: number;
  /** Hover before a click (ms). */
  hoverMin: number; hoverMax: number;
}

const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

/** Same account → same habits; different accounts → different habits. */
export function personaFor(seed: string): Persona {
  const h = createHash('sha256').update(`sm-hand:${seed}`).digest();
  const u = (i: number) => h.readUInt16BE(i * 2) / 65535;
  const idleMin = Math.round(900 + u(4) * 1800);
  const hoverMin = Math.round(60 + u(7) * 160);
  return {
    maxTime: round(0.6 + u(0) * 1.2),
    restX: round(0.3 + u(1) * 0.4), restY: round(0.3 + u(2) * 0.4), spread: round(0.1 + u(3) * 0.2),
    idleMin, idleMax: idleMin + Math.round(1500 + u(5) * 5000),
    drift: round(0.25 + u(6) * 0.5),
    hoverMin, hoverMax: hoverMin + Math.round(120 + u(8) * 420),
  };
}

const rand = (min: number, max: number) => min + Math.random() * (max - min);
/** Roughly normal (sum of uniforms), so the hand stays near its resting zone. */
const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const positions = new WeakMap<Page, { x: number; y: number }>();
async function size(page: Page) {
  const v = page.viewportSize();
  if (v) return v;
  const s = await page.evaluate(() => [innerWidth, innerHeight]).catch(() => null) as [number, number] | null;
  return s && s[0] > 0 && s[1] > 0 ? { width: s[0], height: s[1] } : { width: 1280, height: 720 };
}

/** One idle move: a small drift near where the cursor is, or a move to somewhere in the resting zone. */
export async function glance(page: Page, persona: Persona) {
  if (page.isClosed()) return;
  const { width, height } = await size(page);
  const at = positions.get(page) ?? { x: width * persona.restX, y: height * persona.restY };
  const small = Math.random() < persona.drift;
  const x = clamp(small ? at.x + gauss() * rand(25, 110) : width * (persona.restX + gauss() * persona.spread * 1.6), 8, width - 8);
  const y = clamp(small ? at.y + gauss() * rand(20, 90) : height * (persona.restY + gauss() * persona.spread * 1.6), 8, height - 8);
  await ensureCursor(page);
  await page.mouse.move(Math.round(x), Math.round(y), { steps: Math.round(rand(4, 12)) }).catch(() => {});
  positions.set(page, { x, y });
}

/** Wait `ms` like a person: the hand wanders now and then (persona rhythm). `check` throws to stop. */
export async function idle(page: Page, persona: Persona, ms: number, check: () => void = () => {}) {
  const until = Date.now() + ms;
  let next = Date.now() + rand(persona.idleMin * 0.4, persona.idleMax * 0.6);
  while (Date.now() < until) {
    check();
    if (Date.now() >= next) {
      await glance(page, persona);
      next = Date.now() + rand(persona.idleMin, persona.idleMax);
    }
    await sleep(Math.max(0, Math.min(400, until - Date.now(), next - Date.now())));
  }
}

/** Move to a random point inside the element (not its exact centre), hover a moment, then click. */
export async function humanClick(page: Page, target: { boundingBox: () => Promise<{ x: number; y: number; width: number; height: number } | null>; click: (o?: Record<string, unknown>) => Promise<void>; scrollIntoViewIfNeeded?: (o?: { timeout?: number }) => Promise<void> }, persona: Persona, options: Record<string, unknown> = {}) {
  // Studio scrolls in narrow windows: bring the control into view first, then reach for it.
  await target.scrollIntoViewIfNeeded?.({ timeout: 3000 }).catch(() => {});
  const box = await target.boundingBox().catch(() => null);
  if (box && box.width > 2 && box.height > 2) {
    const px = clamp(box.width / 2 + gauss() * box.width * 0.22, 2, box.width - 2);
    const py = clamp(box.height / 2 + gauss() * box.height * 0.22, 2, box.height - 2);
    await ensureCursor(page);
    await page.mouse.move(Math.round(box.x + px), Math.round(box.y + py), { steps: Math.round(rand(5, 14)) }).catch(() => {});
    positions.set(page, { x: box.x + px, y: box.y + py });
    await sleep(rand(persona.hoverMin, persona.hoverMax));
    return target.click({ ...options, position: { x: px, y: py }, delay: Math.round(rand(35, 140)) });
  }
  return target.click(options);
}

// A visible arrow that follows the REAL mouse events in the page, so the user can watch the
// (humanized) path. Purely visual: pointer-events none, removed by any navigation; idempotent.
const CURSOR_SCRIPT = `(() => {
  const g = globalThis;
  if (g.__smCursor && document.getElementById('sm-cursor')) return;
  const el = document.getElementById('sm-cursor') || document.createElement('div');
  el.id = 'sm-cursor';
  el.style.cssText = 'position:fixed;z-index:2147483647;left:0;top:0;width:22px;height:22px;pointer-events:none;filter:drop-shadow(0 1px 2px rgba(0,0,0,.5));transform:translate(-40px,-40px)';
  el.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="#fff" stroke="#000" stroke-width="1.2" style="pointer-events:none"><path d="M5 3l15 9-6.5 1.7L10.5 20 5 3z"/></svg>';
  (document.body || document.documentElement).appendChild(el);
  if (g.__smCursor) return;
  g.__smCursor = true;
  const at = e => { const c = document.getElementById('sm-cursor'); if (c) c.style.transform = 'translate(' + (e.clientX - 5) + 'px,' + (e.clientY - 3) + 'px)'; };
  addEventListener('mousemove', at, { capture: true, passive: true });
  addEventListener('mousedown', () => { const c = document.getElementById('sm-cursor'); if (c) c.animate([{ opacity: 1, scale: '.7' }, { opacity: 1, scale: '1' }], { duration: 180 }); }, { capture: true, passive: true });
})()`;
export const ensureCursor = (page: Page) => page.evaluate(CURSOR_SCRIPT).catch(() => {});
