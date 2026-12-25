// What a Page earned from content monetization, per day (read-only).
//
// Seen live on Graph v23 (2026-12, a page paid in USD):
//   - content_monetization_earnings: { currency, microAmount } per Pacific day. microAmount is
//     millionths of a CENT: 100,000,000 = 1 USD, not 1,000,000. The same days read as dollars in
//     monetization_approximate_earnings are exactly 1/100 of microAmount / 1,000,000, and most
//     days are whole cents. Meta documents neither unit.
//   - monetization_approximate_earnings: a bare number without a currency; used as a cross-check
//     and returned as is, never added to the first one.
//   - `since` drops the day it falls in, so the request starts a day early.
//   - Pages that are not in the program also answer 0, so 0 proves nothing.
//   - One insights request covers about 93 days at most.
//   - With breakdown=earning_source the same metric answers plain dollars (0.22) per source
//     ("reel"), rounded to cents. When Graph refuses the split the totals are still returned.

import { graphBatch, isAbuseError, parseGraphError, type BatchItemResult } from "@/lib/facebook";
import { dayOf, fetchPageBatch, isInvalidMetric, pacificDate, shiftDay, withPageToken, type ReachCandidate } from "@/lib/page-reach";

export const MAX_EARNING_DAYS = 90;
const DEFAULT_DAYS = 28;
const MICRO = 100_000_000; // microAmount per 1 unit of currency (see above)

export interface EarningsRange { from: string; to: string }

export interface PageEarnings {
  ok: true;
  via: string;
  from: string;
  to: string;
  /** Sum of the days Facebook answered; null when it answered none. */
  total: number | null;
  currency: string | null;
  /** Every day of the range; amount null = Facebook has no number for that day (yet). */
  daily: Array<{ date: string; amount: number | null }>;
  daysWithData: number;
  /** Per source as Meta names it ("reel"…), rounded to cents by Meta; null when Facebook does not give the split. */
  bySource: Record<string, number> | null;
  /** monetization_approximate_earnings (all sources except bonuses); Meta states no unit. */
  approximate: { total: number; unit: null; daily: Array<{ date: string; value: number }> } | null;
  notes: string[];
}
export type EarningsResult = PageEarnings | { ok: false; error: string };

export class EarningsInputError extends Error {}

const isDate = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const blank = (v: unknown) => v === undefined || v === null || v === "";

/** `from`/`to` (YYYY-MM-DD, both included) or the last `days` days up to today; Pacific days, as Meta counts. */
export function earningsRange(q: { days?: unknown; from?: unknown; to?: unknown }, now: Date = new Date()): EarningsRange {
  const today = pacificDate.format(now);
  if (!blank(q.from) || !blank(q.to)) {
    if (!blank(q.days)) throw new EarningsInputError("Chỉ dùng days, hoặc from/to, không cả hai");
    if (!isDate(q.from)) throw new EarningsInputError("from: cần ngày dạng YYYY-MM-DD");
    if (!blank(q.to) && !isDate(q.to)) throw new EarningsInputError("to: cần ngày dạng YYYY-MM-DD");
    const from = q.from;
    const to = blank(q.to) || (q.to as string) > today ? today : (q.to as string);
    if (from > to) throw new EarningsInputError("from phải trước hoặc bằng to, và không ở tương lai");
    if (shiftDay(from, MAX_EARNING_DAYS - 1) < to) throw new EarningsInputError(`Tối đa ${MAX_EARNING_DAYS} ngày mỗi lần`);
    return { from, to };
  }
  const days = blank(q.days) ? DEFAULT_DAYS : Number(q.days);
  if (!Number.isInteger(days) || days < 1 || days > MAX_EARNING_DAYS) throw new EarningsInputError(`days phải là số nguyên 1–${MAX_EARNING_DAYS}`);
  return { from: shiftDay(today, 1 - days), to: today };
}

type Row = { value?: unknown; end_time?: string; earning_source?: unknown };
type Insights = { data?: Array<{ values?: Row[] }> };

/** { currency, microAmount } → micros; a plain 0 is 0. Anything else is not guessed at. */
function money(v: unknown): { micros: number; currency: string | null } | null {
  if (v === 0) return { micros: 0, currency: null };
  if (!v || typeof v !== "object") return null;
  const m = v as { microAmount?: unknown; currency?: unknown };
  const micros = typeof m.microAmount === "string" && m.microAmount.trim() ? Number(m.microAmount) : m.microAmount;
  if (typeof micros !== "number" || !Number.isFinite(micros)) return null;
  return { micros, currency: typeof m.currency === "string" ? m.currency : null };
}

const rowsOf = (r: BatchItemResult<Insights>, range: EarningsRange) =>
  (r.data?.data ?? []).flatMap((s) => s.values ?? [])
    .flatMap((v) => (v.end_time ? [{ ...v, date: dayOf(v.end_time) }] : []))
    .filter((v) => v.date >= range.from && v.date <= range.to);

/** Micros per source, or null when there is no split we can read in full. */
function sourcesOf(rows: Row[], currency: string | null): Map<string, number> | null {
  const out = new Map<string, number>();
  for (const v of rows) {
    // Seen live: one row per day and source, value = plain currency units rounded to cents.
    const m = typeof v.value === "number" ? { micros: Math.round(v.value * MICRO), currency: null } : money(v.value);
    if (m?.micros === 0) continue;
    if (!m || typeof v.earning_source !== "string" || (m.currency && currency && m.currency !== currency)) return null;
    out.set(v.earning_source, (out.get(v.earning_source) ?? 0) + m.micros);
  }
  return out.size ? out : null;
}

/** content_monetization_earnings per day, and whatever makes the sum incomplete. */
function readDays(main: BatchItemResult<Insights>, range: EarningsRange) {
  const problems: string[] = [];
  const byDay = new Map<string, number>(); // date → micros
  const currencies = new Set<string>();
  let unreadable: unknown;
  for (const v of rowsOf(main, range)) {
    const m = money(v.value);
    if (!m) { unreadable ??= v.value ?? "null"; continue; }
    if (m.currency) currencies.add(m.currency);
    byDay.set(v.date, m.micros);
  }
  if (!main.ok) problems.push(`Facebook không trả thu nhập kiếm tiền nội dung cho Trang này: ${parseGraphError(main.error).message}`);
  if (unreadable !== undefined) problems.push(`Có ngày Facebook trả số ở dạng lạ, không tính vào tổng: ${JSON.stringify(unreadable).slice(0, 200)}`);
  const mixed = currencies.size > 1;
  if (mixed) problems.push(`Có nhiều loại tiền (${[...currencies].join(", ")}) nên không cộng tổng`);
  return { byDay, mixed, currency: currencies.size === 1 ? [...currencies][0] : null, problems };
}

export function buildEarnings(
  [main, split, approx]: BatchItemResult<Insights>[],
  range: EarningsRange,
): Omit<PageEarnings, "ok" | "via"> {
  const { byDay, mixed, currency, problems } = readDays(main, range);
  const notes = [...problems];
  const daily: PageEarnings["daily"] = [];
  for (let d = range.from; d <= range.to; d = shiftDay(d, 1)) {
    const micros = byDay.get(d);
    daily.push({ date: d, amount: micros === undefined || mixed ? null : micros / MICRO });
  }
  const micros = [...byDay.values()].reduce((a, b) => a + b, 0);
  const total = byDay.size && !mixed ? micros / MICRO : null;
  if (total === 0) notes.push("Tổng bằng 0: Facebook cũng trả 0 cho Trang chưa bật kiếm tiền, nên chưa biết Trang đã bật hay chưa");
  if (total) notes.push("Số ước tính của Meta, có thể đổi sau khi xét duyệt; vài ngày gần nhất thường chưa đủ");

  const splitRows = split?.ok ? rowsOf(split, range) : [];
  const sources = mixed ? null : sourcesOf(splitRows, currency);
  if (total && !sources) {
    const paid = splitRows.find((v) => v.value !== 0 && money(v.value)?.micros !== 0);
    notes.push(`Không có phần chia theo nguồn: ${split && !split.ok ? parseGraphError(split.error).message : paid ? `Facebook trả dạng lạ ${JSON.stringify(paid).slice(0, 300)}` : "Facebook không trả số nào"}`);
  }
  const approxRows = approx?.ok ? rowsOf(approx, range).filter((v): v is typeof v & { value: number } => typeof v.value === "number") : [];
  const approxTotal = approxRows.reduce((a, v) => a + v.value, 0);
  if (total && currency !== "USD") notes.push("Cách đổi đơn vị mới chỉ kiểm chứng với USD, hãy so lại với Meta Business Suite");
  if (total && approxRows.length && Math.abs(approxTotal - total) > Math.max(0.05, total * 0.05)) {
    notes.push(`Chỉ số ước tính thứ hai của Meta cho ${approxTotal}, lệch với tổng này; hãy so lại với Meta Business Suite`);
  }
  return {
    ...range, total, currency, daily, daysWithData: byDay.size,
    bySource: sources && Object.fromEntries([...sources].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, v / MICRO])),
    approximate: approxRows.length
      ? { total: approxTotal, unit: null, daily: approxRows.map((v) => ({ date: v.date, value: v.value })) }
      : null,
    notes,
  };
}

// One day of slack on both sides (92 days at most); rowsOf() keeps only the asked days.
const at = (date: string, hours: number) => Date.parse(`${date}T00:00:00Z`) / 1000 + hours * 3600;
const metricPath = (pageId: string, metric: string, range: EarningsRange) =>
  `/${pageId}/insights?metric=${metric}&period=day&since=${at(range.from, -4)}&until=${at(range.to, 68)}`;

/** What the "Thu nhập" tab keeps per page: 90 days, so any range inside them needs no new call. */
export interface EarningsDays {
  from: string;
  to: string;
  currency: string | null;
  /** Only the days that earned something. */
  days: Record<string, number>;
  /** Facebook answered no day at all, or part of the answer could not be used. */
  problem: string | null;
}

/** The last 90 days of up to 50 pages with one Graph Batch call (see fetchPageBatch). */
export function fetchEarningsDays(items: Array<{ pageId: string; candidates: ReachCandidate[] }>, now: Date = new Date()) {
  const range = earningsRange({ days: MAX_EARNING_DAYS }, now);
  return fetchPageBatch<EarningsDays>(items, (id) => metricPath(id, "content_monetization_earnings", range), (data) => {
    const d = readDays({ ok: true, data: data as Insights }, range);
    const problems = d.byDay.size || d.problems.length ? d.problems : ["Facebook không trả số nào cho Trang này"];
    return {
      ...range, currency: d.currency,
      days: d.mixed ? {} : Object.fromEntries([...d.byDay].filter(([, v]) => v !== 0).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, v / MICRO])),
      problem: problems.join(". ") || null,
    };
  });
}

/** One Graph Batch call per page (plus one to get the Page token when it is not cached). */
export async function fetchPageEarnings(pageId: string, candidates: ReachCandidate[], range: EarningsRange): Promise<EarningsResult> {
  if (!candidates.length) return { ok: false, error: "Không có token nào của bạn quản lý Trang này (mở Insight để đọc lại danh sách Trang)" };
  const path = (metric: string) => metricPath(pageId, metric, range);
  try {
    const r = await withPageToken(pageId, candidates, async (token) => {
      const items = await graphBatch<Insights>([
        path("content_monetization_earnings"),
        `${path("content_monetization_earnings")}&breakdown=earning_source`,
        path("monetization_approximate_earnings"),
      ], token);
      // Wrong permission, dead token, rate limit: let the token pool try the next one.
      if (!items[0].ok && (isAbuseError(items[0].error) || !isInvalidMetric(items[0].error))) throw items[0].error;
      return items;
    });
    if ("permissionError" in r) {
      return { ok: false, error: `Token thiếu quyền xem số liệu kiếm tiền của Trang (cần read_insights và quyền xem thu nhập trên Trang). Chi tiết: ${r.permissionError}` };
    }
    return { ok: true, via: r.via, ...buildEarnings(r.value, range) };
  } catch (e) {
    if (!(e as { graph?: unknown })?.graph) return { ok: false, error: e instanceof Error ? e.message : String(e) };
    const info = parseGraphError(e);
    return { ok: false, error: `Lỗi Graph${info.code ? ` #${info.code}` : ""}: ${info.message}` };
  }
}
