// Creator Rewards state of a TikTok account, read by the Windows program from TikTok Studio →
// Monetization (browser-agent/src/rewards.ts) and kept on the account. Shared by server and UI.

export const REWARDS_STATUSES = ["joined", "eligible", "ineligible", "unavailable", "restricted"] as const;
export type RewardsStatus = (typeof REWARDS_STATUSES)[number];
/** met/total: requirements met. button: TikTok's own button text. income: every program together. */
export interface RewardsDetail { met?: number; total?: number; button?: string; income7?: string; income30?: string }

/** Filter names (account table, MCP). "unchecked" = never checked. */
export const REWARDS_LABEL: Record<RewardsStatus | "unchecked", string> = {
  joined: "Đang tham gia", eligible: "Có nút Join", ineligible: "Chưa đủ điều kiện",
  unavailable: "Không có chương trình", restricted: "Bị hạn chế", unchecked: "Chưa kiểm tra",
};

/** What the agent reported, reduced to the known fields; null = not a valid result. */
export function cleanRewards(raw: unknown): { status: RewardsStatus; detail: RewardsDetail } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const status = r.restricted === true ? "restricted" : r.status;
  if (typeof status !== "string" || !(REWARDS_STATUSES as readonly string[]).includes(status)) return null;
  const n = (v: unknown) => (Number.isInteger(v) && Number(v) >= 0 && Number(v) <= 99 ? Number(v) : undefined);
  const s = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
  const detail: RewardsDetail = { met: n(r.met), total: n(r.total), button: s(r.button, 40), income7: s(r.income7, 24), income30: s(r.income30, 24) };
  return { status: status as RewardsStatus, detail: JSON.parse(JSON.stringify(detail)) as RewardsDetail };
}

export function parseRewardsDetail(json: string | null | undefined): RewardsDetail {
  try { return json ? (JSON.parse(json) as RewardsDetail) : {}; } catch { return {}; }
}

/** Short text for the badge: "Chưa đủ điều kiện · 3/4". */
export const rewardsBadgeText = (status: RewardsStatus, d: RewardsDetail) =>
  REWARDS_LABEL[status] + (status === "ineligible" && d.total ? ` · ${d.met ?? 0}/${d.total}` : "");
