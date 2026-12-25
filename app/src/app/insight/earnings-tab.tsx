"use client";

import { groupLabel, isInGroup, orderGroups, type PageGroup as Group } from "@/lib/page-groups";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { postJson } from "@/lib/req-body";
import { ChevronDown, RefreshCw } from "lucide-react";
import { LineChart, Sparkline, ddmm, type DayPoint } from "./charts";

// "Thu nhập" tab of Insight: content monetization earnings of every page. The server reads 90
// days per page at once and saves them, so changing the dates here never calls Facebook. The
// split per source is read only for the page the user opens.

interface Page { id: string; name: string; tokenIds: number[] }
interface EarningsDays { from: string; to: string; currency: string | null; days: Record<string, number>; problem: string | null }
type PageState = { status: "loading" } | { status: "ok"; data: EarningsDays; stale?: string } | { status: "error"; error: string };
type Sources = { status: "loading" } | { status: "ok"; bySource: Record<string, number> | null; notes: string[] } | { status: "error"; error: string };

type Preset = "today" | "7d" | "28d" | "90d" | "custom";
const PRESETS: Array<{ key: Preset; label: string; days: number }> = [
  { key: "today", label: "Hôm nay", days: 1 },
  { key: "7d", label: "7 ngày", days: 7 },
  { key: "28d", label: "28 ngày", days: 28 },
  { key: "90d", label: "90 ngày", days: 90 },
  { key: "custom", label: "Chọn ngày", days: 0 },
];
const MAX_DAYS = 90;
const BATCH_SIZE = 10; // pages per request, 6 requests in flight — as Reach
const CONCURRENCY = 6;
const STALE_MS = 2 * 60 * 60_000;
const SOURCE_NAMES: Record<string, string> = { reel: "Reels", video: "Video", image: "Ảnh", photo: "Ảnh", text: "Chữ", story: "Tin", live: "Live", link: "Link" };

const pacific = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
const shiftDay = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const amount = (n: number) => (n > 0 && n < 0.005 ? "<0,01" : n.toLocaleString("vi-VN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const money = (n: number, currency: string | null) => `${amount(n)} ${currency ?? ""}`.trim();
const sumIn = (d: EarningsDays, from: string, to: string) => Object.entries(d.days).reduce((a, [day, v]) => (day >= from && day <= to ? a + v : a), 0);

async function getJson<T>(run: Promise<Response>): Promise<T & { error?: string }> {
  try {
    const res = await run;
    const data = await res.json().catch(() => ({}));
    return res.ok || data.error ? data : { ...data, error: `Lỗi máy chủ (HTTP ${res.status})` };
  } catch (e) {
    return { error: `Lỗi kết nối: ${e instanceof Error ? e.message : String(e)}` } as T & { error?: string };
  }
}

export function EarningsTab({ pages, groups, assignments, username }: {
  pages: Page[]; groups: Group[]; assignments: Record<string, number>; username: string | null;
}) {
  const today = pacific.format(new Date());
  const prefKey = username ? `rmf_insight_earnings_${username}` : null;
  const [preset, setPreset] = useState<Preset>("28d");
  const [custom, setCustom] = useState({ from: shiftDay(today, -6), to: today });
  const [group, setGroup] = useState<"all" | "none" | number>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"amount" | "name">("amount");
  const [state, setState] = useState<Record<string, PageState>>({});
  const [savedAt, setSavedAt] = useState<Record<string, number>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [booted, setBooted] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [sources, setSources] = useState<Record<string, Sources>>({}); // `${page}|${from}|${to}`
  const loadingRef = useRef(false);

  // The chosen range is remembered per user (not the custom dates: they go out of date).
  useEffect(() => {
    try {
      const p = prefKey && localStorage.getItem(prefKey);
      if (PRESETS.some((x) => x.key === p && x.key !== "custom")) setPreset(p as Preset);
    } catch { /* storage unavailable */ }
  }, [prefKey]);
  function choosePreset(p: Preset) {
    setPreset(p);
    try { if (prefKey && p !== "custom") localStorage.setItem(prefKey, p); } catch { /* ignore */ }
  }

  // --- data -----------------------------------------------------------------
  async function load(list: Page[]) {
    if (!list.length || loadingRef.current) return;
    loadingRef.current = true;
    setState((prev) => ({ ...Object.fromEntries(list.map((p) => [p.id, { status: "loading" } as PageState])), ...Object.fromEntries(Object.entries(prev).filter(([, s]) => s.status === "ok")) }));
    setProgress({ done: 0, total: list.length });
    const chunks: Page[][] = [];
    for (let i = 0; i < list.length; i += BATCH_SIZE) chunks.push(list.slice(i, i + BATCH_SIZE));
    let next = 0, done = 0;
    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, async () => {
        while (next < chunks.length) {
          const chunk = chunks[next++];
          const r = await getJson<{ results?: Record<string, EarningsDays | { error: string }> }>(
            postJson("/api/insight/earnings-batch", { pages: chunk.map((p) => ({ pageId: p.id, tokens: p.tokenIds })) }, { cache: "no-store" }),
          );
          const at = Math.floor(Date.now() / 1000);
          const good: Record<string, number> = {};
          const got = chunk.map((p) => {
            const x = r.results?.[p.id];
            if (x && !("error" in x)) { good[p.id] = at; return [p.id, { data: x }] as const; }
            return [p.id, { error: (x && "error" in x ? x.error : r.error) || "Không đọc được" }] as const;
          });
          setState((prev) => {
            const out = { ...prev };
            for (const [id, x] of got) {
              const old = prev[id];
              // A failed refresh keeps the last good numbers.
              out[id] = "data" in x ? { status: "ok", data: x.data } : old?.status === "ok" ? { ...old, stale: x.error } : { status: "error", error: x.error };
            }
            return out;
          });
          setSavedAt((prev) => ({ ...prev, ...good }));
          setProgress({ done: (done += chunk.length), total: list.length });
        }
      }));
      setSources({});
    } finally {
      setProgress(null);
      loadingRef.current = false;
    }
  }

  useEffect(() => {
    void (async () => {
      const r = await getJson<{ items?: Record<string, { data: EarningsDays; fetchedAt: number }> }>(fetch("/api/insight/snapshots?kind=earnings", { cache: "no-store" }));
      const items = Object.entries(r.items ?? {});
      setState(Object.fromEntries(items.map(([id, v]) => [id, { status: "ok", data: v.data }])));
      setSavedAt(Object.fromEntries(items.map(([id, v]) => [id, v.fetchedAt])));
      setBooted(true);
    })();
  }, []);
  const pagesKey = pages.map((p) => p.id).join(",");
  // On open: only pages never read, or read more than 2 hours ago.
  useEffect(() => {
    if (!booted) return;
    const old = Date.now() / 1000 - STALE_MS / 1000;
    void load(pages.filter((p) => !(savedAt[p.id] > old)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booted, pagesKey]);

  // Pages that joined the list while another load was running.
  const unread = booted && !progress && pages.some((p) => !state[p.id]);
  useEffect(() => {
    if (unread) void load(pages.filter((p) => !state[p.id]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unread]);

  // --- what is shown -------------------------------------------------------
  const min = shiftDay(today, 1 - MAX_DAYS);
  const clamp = (d: string) => (!d || d < min ? min : d > today ? today : d);
  const [a, b] = [clamp(custom.from), clamp(custom.to)];
  const to = preset === "custom" ? (a > b ? a : b) : today;
  const from = preset === "custom" ? (a > b ? b : a) : shiftDay(today, 1 - PRESETS.find((p) => p.key === preset)!.days);
  const dates = useMemo(() => {
    const out: string[] = [];
    for (let d = from; d <= to; d = shiftDay(d, 1)) out.push(d);
    return out;
  }, [from, to]);
  const prevFrom = shiftDay(from, -dates.length), prevTo = shiftDay(from, -1);

  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const groupOf = (id: string) => groupById.get(assignments[id]) ?? null;
  const term = search.trim().toLowerCase();
  const rows = pages
    .filter((p) => (group === "all" || (group === "none" ? !groupOf(p.id) : isInGroup(assignments[p.id], group, groupById))) && (!term || p.name.toLowerCase().includes(term) || p.id.includes(term)))
    .map((page) => {
      const s = state[page.id];
      const data = s?.status === "ok" ? s.data : null;
      const earned = data ? Object.keys(data.days).filter((d) => data.days[d] > 0).sort() : [];
      return { page, s, data, total: data ? sumIn(data, from, to) : null, last: earned[earned.length - 1] ?? null };
    })
    .sort((x, y) => (sort === "amount" ? (y.total ?? -1) - (x.total ?? -1) : 0) || x.page.name.localeCompare(y.page.name, "vi"));

  // Different currencies are never added together: one total per currency, the largest group first.
  const byCurrency = new Map<string, { total: number; prev: number; rows: typeof rows }>();
  for (const r of rows) {
    if (!r.data || !Object.keys(r.data.days).length) continue;
    const key = r.data.currency ?? "";
    const cur = byCurrency.get(key) ?? { total: 0, prev: 0, rows: [] };
    cur.total += r.total ?? 0;
    cur.prev += sumIn(r.data, prevFrom, prevTo);
    cur.rows.push(r);
    byCurrency.set(key, cur);
  }
  const totals = [...byCurrency].sort((x, y) => y[1].rows.length - x[1].rows.length);
  const [mainCurrency, main] = totals[0] ?? [null, null];
  const read = rows.filter((r) => r.data).length;
  const earning = rows.filter((r) => (r.total ?? 0) > 0);
  const top = main?.rows.reduce<(typeof rows)[number] | null>((best, r) => ((r.total ?? 0) > (best?.total ?? 0) ? r : best), null) ?? null;
  const chart: DayPoint[] = dates.map((date) => ({ date, value: main ? main.rows.reduce((s, r) => s + (r.data!.days[date] ?? 0), 0) : null }));
  const points = (d: EarningsDays): DayPoint[] => dates.map((date) => ({ date, value: d.days[date] ?? 0 }));
  const times = rows.map((r) => savedAt[r.page.id]).filter(Boolean);
  const updated = times.length ? new Date(Math.min(...times) * 1000).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : null;
  const rangeText = from === to ? ddmm(from) : `${ddmm(from)} – ${ddmm(to)}`;

  // The open page's split per source, for the range shown.
  const openKey = openId ? `${openId}|${from}|${to}` : null;
  const openRow = openId ? rows.find((r) => r.page.id === openId) : undefined;
  const wantSplit = !!openKey && (openRow?.total ?? 0) > 0 && !sources[openKey] && !progress;
  useEffect(() => {
    if (!wantSplit || !openKey || !openRow) return;
    // Wait a moment: typing a date changes the range several times.
    const timer = setTimeout(async () => {
      setSources((p) => ({ ...p, [openKey]: { status: "loading" } }));
      const q = new URLSearchParams({ pageId: openRow.page.id, tokens: openRow.page.tokenIds.join(","), from, to });
      const r = await getJson<{ bySource?: Record<string, number> | null; notes?: string[] }>(fetch(`/api/insight/earnings?${q}`, { cache: "no-store" }));
      setSources((p) => ({ ...p, [openKey]: r.error ? { status: "error", error: r.error } : { status: "ok", bySource: r.bySource ?? null, notes: r.notes ?? [] } }));
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantSplit, openKey]);

  const status = (r: (typeof rows)[number]) => {
    if (!r.s || r.s.status === "loading") return <span className="pill">Đang tải…</span>;
    if (r.s.status === "error") return <span className="pill err" title={r.s.error}>Lỗi</span>;
    if (r.s.stale) return <span className="pill" title={`Lần cập nhật gần nhất lỗi, đang hiện số đã lưu. ${r.s.stale}`}>Số cũ</span>;
    if (r.s.data.problem) return <span className="pill err" title={r.s.data.problem}>Thiếu số</span>;
    return r.last ? <span className="pill ok">Có thu nhập</span> : <span className="pill" title="Facebook trả 0 trong 90 ngày. Trang chưa bật kiếm tiền cũng trả 0.">Chưa có</span>;
  };

  const details = (r: (typeof rows)[number]) => {
    const src = openKey ? sources[openKey] : undefined;
    const earnedDays = r.data ? dates.filter((d) => r.data!.days[d]).reverse() : [];
    const problem = r.s?.status === "error" ? r.s.error : r.s?.status === "ok" ? r.s.stale ?? r.s.data.problem : null;
    return (
      <div className="earn-detail">
        {problem && <p className="earn-problem">{problem}</p>}
        {r.data && !earnedDays.length && <p>Không có thu nhập trong {rangeText}.</p>}
        {r.data && earnedDays.length > 0 && (
          <>
            <div>
              <span className="kpi-label">Theo nguồn</span>
              {!src || src.status === "loading" ? <p>Đang tải…</p>
                : src.status === "error" ? <p className="earn-problem">{src.error}</p>
                : !src.bySource ? <p>{src.notes.find((n) => n.startsWith("Không có phần chia")) ?? "Facebook không trả phần chia theo nguồn."}</p>
                : <ul className="earn-list">{Object.entries(src.bySource).map(([k, v]) => <li key={k}><span>{SOURCE_NAMES[k.toLowerCase()] ?? k}</span><b className="insight-num">{money(v, r.data!.currency)}</b></li>)}</ul>}
            </div>
            <div>
              <span className="kpi-label">Theo ngày</span>
              <ul className="earn-list earn-days">{earnedDays.map((d) => <li key={d}><span>{ddmm(d)}</span><b className="insight-num">{money(r.data!.days[d], r.data!.currency)}</b></li>)}</ul>
            </div>
          </>
        )}
      </div>
    );
  };

  const avatar = (p: Page) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={`https://graph.facebook.com/${p.id}/picture?type=square`} alt="" width={24} height={24} loading="lazy" style={{ borderRadius: "50%", flex: "none", background: "var(--bg-3)" }} />
  );
  const toggle = (id: string) => setOpenId((cur) => (cur === id ? null : id));

  if (!pages.length) return <div className="card" style={{ color: "var(--muted)" }}>Chưa có Trang nào. Thêm token ở tab “Quản lý token”.</div>;

  return (
    <>
      <div className="earn-tools">
        <div className="btn-group" role="tablist" aria-label="Khoảng thời gian">
          {PRESETS.map((p) => (
            <button key={p.key} role="tab" aria-selected={preset === p.key} className={`btn-seg${preset === p.key ? " active" : ""}`} onClick={() => choosePreset(p.key)}>{p.label}</button>
          ))}
        </div>
        {preset === "custom" && (
          <span className="earn-dates">
            <input className="input" type="date" aria-label="Từ ngày" min={min} max={today} value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
            <span aria-hidden="true">–</span>
            <input className="input" type="date" aria-label="Đến ngày" min={min} max={today} value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
          </span>
        )}
        <select className="input" aria-label="Xem theo nhóm" value={String(group)} onChange={(e) => setGroup(e.target.value === "all" || e.target.value === "none" ? e.target.value : Number(e.target.value))}>
          <option value="all">Tất cả nhóm ({pages.length} Trang)</option>
          {orderGroups(groups).map((g) => <option key={g.id} value={g.id}>{groupLabel(g, groupById)}</option>)}
          <option value="none">Chưa phân nhóm</option>
        </select>
        <input className="input earn-search" placeholder="Tìm Trang theo tên hoặc ID" data-search value={search} onChange={(e) => setSearch(e.target.value)} />
        <span className="mono earn-updated" title="Mở tab là tự cập nhật nếu số liệu cũ hơn 2 giờ">
          {progress ? `Đang tải ${progress.done}/${progress.total} Trang…` : updated ? `Cập nhật ${updated}` : ""}
        </span>
        <button className="btn btn-primary" style={{ padding: "5px 10px", fontSize: 11 }} disabled={!!progress} onClick={() => void load(pages)}>
          <RefreshCw size={14} aria-hidden="true" className={progress ? "spin" : undefined} /> Cập nhật
        </button>
      </div>

      <div className="kpi-grid insight-kpis earn-kpis">
        <div className="kpi">
          <span className="kpi-label">Tổng thu nhập</span>
          <span className="kpi-num insight-num">{totals.length ? totals.map(([c, t]) => money(t.total, c)).join(" + ") : read ? "0,00" : "—"}</span>
          <span className="kpi-sub insight-sub">{rangeText} · số ước tính của Meta</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">{dates.length === 1 ? "Ngày liền trước" : `${dates.length} ngày liền trước`}</span>
          <span className="kpi-num insight-num">{prevFrom < min ? "—" : totals.length ? totals.map(([c, t]) => money(t.prev, c)).join(" + ") : read ? "0,00" : "—"}</span>
          <span className="kpi-sub insight-sub">{prevFrom < min ? `Facebook chỉ cho xem ${MAX_DAYS} ngày` : prevFrom === prevTo ? ddmm(prevFrom) : `${ddmm(prevFrom)} – ${ddmm(prevTo)}`}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Trang có thu nhập</span>
          <span className="kpi-num insight-num">{earning.length}<span style={{ color: "var(--muted)", fontSize: "0.6em" }}>/{rows.length}</span></span>
          <span className="kpi-sub insight-sub">{read < rows.length ? `Đã đọc được ${read} Trang` : "Trong khoảng ngày đang xem"}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Cao nhất</span>
          <span className="kpi-num insight-num">{top ? money(top.total!, top.data!.currency) : "—"}</span>
          <span className="kpi-sub insight-sub insight-ellipsis" style={{ maxWidth: "100%" }} title={top?.page.name}>{top?.page.name ?? "—"}</span>
        </div>
      </div>

      {dates.length > 1 && main && (
        <div className="card insight-chart">
          <div className="insight-chart-head">
            <span className="kpi-label">Thu nhập theo ngày</span>
            <span className="section-label">{totals.length > 1 ? `Chỉ các Trang nhận ${mainCurrency || "loại tiền chưa rõ"} · ` : ""}giờ Thái Bình Dương</span>
          </div>
          <LineChart points={chart} label="Biểu đồ thu nhập theo ngày" format={amount} unit={` ${mainCurrency ?? ""}`} />
        </div>
      )}

      {rows.length === 0 ? <div className="card" style={{ color: "var(--muted)" }}>Không có Trang nào khớp.</div> : (
        <section className="section">
          <div className="m-list only-phone">
            {rows.map((r) => (
              <article key={r.page.id} className="earn-card">
                <button className="earn-card-head" aria-expanded={openId === r.page.id} onClick={() => toggle(r.page.id)}>
                  {avatar(r.page)}
                  <span className="earn-card-name">{r.page.name}</span>
                  <span className="insight-num"><b>{r.total == null ? "—" : money(r.total, r.data!.currency)}</b></span>
                  <ChevronDown size={16} aria-hidden="true" className={openId === r.page.id ? "earn-open" : undefined} />
                </button>
                <span className="earn-card-meta">{status(r)}{r.last && <span>Gần nhất {ddmm(r.last)}</span>}</span>
                {openId === r.page.id && details(r)}
              </article>
            ))}
          </div>
          <div className="table-wrap insight-table-wrap only-wide">
            <table className="table insight-table">
              <thead>
                <tr>
                  <th aria-sort={sort === "name" ? "ascending" : undefined}><button className="earn-sort" onClick={() => setSort("name")}>Trang{sort === "name" ? " ↑" : ""}</button></th>
                  <th>Nhóm</th>
                  <th className="right" aria-sort={sort === "amount" ? "descending" : undefined}><button className="earn-sort" onClick={() => setSort("amount")}>Thu nhập{sort === "amount" ? " ↓" : ""}</button></th>
                  <th>Xu hướng</th>
                  <th>Ngày gần nhất có thu nhập</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Fragment key={r.page.id}>
                    <tr className={openId === r.page.id ? "selected" : ""}>
                      <td>
                        <button className="earn-name" aria-expanded={openId === r.page.id} onClick={() => toggle(r.page.id)} title={r.page.name}>
                          {avatar(r.page)}
                          <span className="insight-ellipsis" style={{ maxWidth: 260 }}>{r.page.name}</span>
                          <ChevronDown size={14} aria-hidden="true" className={openId === r.page.id ? "earn-open" : undefined} />
                        </button>
                      </td>
                      <td style={{ fontSize: 12, color: "var(--muted)" }}>{groupOf(r.page.id) ? groupLabel(groupOf(r.page.id)!, groupById) : "—"}</td>
                      <td className="right insight-num" style={{ color: (r.total ?? 0) > 0 ? "var(--good)" : "var(--muted)" }}>{r.total == null ? "—" : money(r.total, r.data!.currency)}</td>
                      <td>{r.data && (r.total ?? 0) > 0 && dates.length > 1 ? <Sparkline points={points(r.data)} /> : <span style={{ color: "var(--dim)" }}>—</span>}</td>
                      <td className="insight-num">{r.last ? ddmm(r.last) : "—"}</td>
                      <td>{status(r)}</td>
                    </tr>
                    {openId === r.page.id && <tr><td colSpan={6}>{details(r)}</td></tr>}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <div className="section-label" style={{ marginTop: 10, lineHeight: 1.6 }}>
            Số ước tính của Meta, có thể đổi sau khi xét duyệt; vài ngày gần nhất thường chưa đủ. Ngày tính theo giờ Thái Bình Dương. Bằng 0 không có nghĩa là Trang chưa bật kiếm tiền.
          </div>
        </section>
      )}
    </>
  );
}
