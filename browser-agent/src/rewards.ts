import type { Page, Response } from 'playwright-core';
import type { Operation } from './operation.js';

// "Kiểm tra Creator Rewards": TikTok Studio → Monetization (calibrated live 2026-12-15). READ-ONLY:
// nothing on the page is clicked (never Join / Get notified). The page itself asks TikTok for every
// monetization program of the signed-in account:
//   …/creator/m10n_center/all_programs      → active / eligible_to_apply / ineligible_to_apply lists
//   …/creator/m10n_center/reward_analytics  → income of the last 7 / 30 / 60 days, all programs together
// and we read those answers as they arrive, which is steadier than the page's text.

export const MONETIZATION = 'https://www.tiktok.com/tiktokstudio/monetization?lang=en';
/** TikTok's id of the Creator Rewards Program. */
const CREATOR_REWARDS = 9;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** joined: in the program · eligible: can join ("Join") · ineligible: requirements not met yet ·
 *  unavailable: TikTok doesn't list the program for this account. */
export type RewardsStatus = 'joined' | 'eligible' | 'ineligible' | 'unavailable';
export interface RewardsResult {
  status: RewardsStatus;
  /** Requirements met / in total, when TikTok counts them (3 of 4). */
  met?: number; total?: number;
  /** TikTok marks the program as restricted for this account. */
  restricted?: boolean;
  /** What TikTok's own button says ("View", "Join", "Ineligible"). */
  button?: string;
  /** Income of ALL programs together, as TikTok writes it ("$12.30"). */
  income7?: string; income30?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 99 ? v : undefined);

/** The account's Creator Rewards state from TikTok's all_programs answer; null = not a usable answer
 *  (an error, or a format we don't know — never guessed as "no program"). */
export function parsePrograms(raw: unknown): RewardsResult | null {
  if (!isObject(raw) || raw.status_code !== 0) return null;
  const lists: Array<[RewardsStatus, unknown]> = [
    ['joined', raw.active_m10n_programs], ['eligible', raw.eligible_to_apply_m10n_programs], ['ineligible', raw.ineligible_to_apply_m10n_programs],
  ];
  // Every account has at least some program in some list (LIVE rewards, Activities…).
  if (!lists.some(([, list]) => Array.isArray(list) && list.length)) return null;
  for (const [status, list] of lists) {
    const program = Array.isArray(list) ? list.find(p => isObject(p) && (p.m10n_project === CREATOR_REWARDS || /^creator rewards program$/i.test(String(p.name ?? '').trim()))) : undefined;
    if (!isObject(program)) continue;
    const total = count(program.total_requirements), met = count(program.requirements_met);
    const button = isObject(program.web_page_info) && typeof program.web_page_info.button_text === 'string' ? program.web_page_info.button_text.trim().slice(0, 40) : '';
    return {
      status, ...(total ? { met: Math.min(met ?? 0, total), total } : {}), ...(button ? { button } : {}),
      ...(isObject(program.access_restriction_info) && program.access_restriction_info.is_access_restricted === true ? { restricted: true } : {}),
    };
  }
  return { status: 'unavailable' };
}

type Income = Pick<RewardsResult, 'income7' | 'income30'>;
/** Income of the last 7 / 30 days from reward_analytics (the page's first call fails with
 *  "Invalid parameters": that answer is null here). */
export function parseIncome(raw: unknown): Income | null {
  if (!isObject(raw) || raw.status_code !== 0) return null;
  const money = (v: unknown) => (isObject(v) && typeof v.formatted === 'string' && /\d/.test(v.formatted) ? v.formatted.trim().slice(0, 24) : undefined);
  const income7 = money(raw.seven_d_income), income30 = money(raw.thirty_d_income);
  return income7 || income30 ? { ...(income7 ? { income7 } : {}), ...(income30 ? { income30 } : {}) } : null;
}

export const rewardsText = (r: RewardsResult) => (r.restricted ? 'Bị hạn chế · ' : '')
  + (r.status === 'joined' ? 'Đang tham gia Creator Rewards' : r.status === 'eligible' ? 'Đủ điều kiện, có nút Join' : r.status === 'ineligible' ? 'Chưa đủ điều kiện' : 'Không có Creator Rewards')
  + (r.status !== 'joined' && r.total ? ` (${r.met}/${r.total} điều kiện)` : '');

/** Open Monetization in the signed-in window and read the Creator Rewards state. Throws
 *  REWARDS_MANUAL (Studio sends the account elsewhere: not signed in) or REWARDS_FAILED. */
export async function checkRewards(page: Page, operation: Operation, onStep: (text: string) => void = () => {}, waitMs = 45000): Promise<RewardsResult> {
  const found: { programs: RewardsResult | null; income: Income | null } = { programs: null, income: null };
  const listen = async (res: Response) => {
    const path = res.url().split('?')[0] ?? '';
    if (!/\/m10n_center\/(all_programs|reward_analytics)\/?$/.test(path)) return;
    const body: unknown = await res.json().catch(() => null);
    if (/all_programs\/?$/.test(path)) found.programs = parsePrograms(body) ?? found.programs;
    else found.income = parseIncome(body) ?? found.income;
  };
  const waitFor = async (key: 'programs' | 'income', ms: number) => {
    for (const until = Date.now() + ms; !found[key] && Date.now() < until;) { operation.check(); await sleep(Math.min(500, ms / 10)); }
  };
  const sentAway = () => { try { const u = new URL(page.url()); return u.hostname === 'www.tiktok.com' && !u.pathname.startsWith('/tiktokstudio'); } catch { return false; } };
  page.on('response', listen);
  try {
    for (let attempt = 1; attempt <= 2 && !found.programs; attempt++) {
      operation.check();
      onStep(attempt === 1 ? 'Mở trang Kiếm tiền' : 'Mở lại trang Kiếm tiền');
      await page.goto(MONETIZATION, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await waitFor('programs', waitMs);
      if (!found.programs && sentAway()) throw new Error('REWARDS_MANUAL');
    }
    if (!found.programs) throw new Error('REWARDS_FAILED');
    // The income comes a moment later; the state alone is enough when it doesn't.
    await waitFor('income', Math.min(10000, waitMs));
    const result: RewardsResult = { ...found.programs, ...found.income };
    onStep(rewardsText(result));
    return result;
  } finally { page.off('response', listen); }
}
