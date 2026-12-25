"use client";

import { groupLabel, isInGroup, orderGroups, type PageGroup as Group } from "@/lib/page-groups";
import { useEffect, useMemo, useRef, useState } from "react";
import { confirmDialog, notify } from "@/app/_components/notify";
import { encodeBodyHeader, postJson } from "@/lib/req-body";
import { Check, ChevronDown, ExternalLink, FileText, RefreshCw, Search, Trash2 } from "lucide-react";

// "Nội dung" tab of Insight: the latest 25 posts of every page (lifetime
// reach / views + engagement), filterable by group, and a per-group content
// performance table — average reach per post vs the previous period of the
// same length. A second view lists the pages' scheduled posts (soonest
// first). Saved snapshots show instantly; Graph is read for pages without
// one, when older than 2 hours, or on "Load nội dung".

interface Page {
  id: string;
  name: string;
  tokenIds: number[];
}

interface Post {
  id: string;
  message: string | null;
  createdTime: string;
  permalink: string | null;
  picture: string | null;
  type: string | null;
  reactions: number;
  comments: number;
  shares: number;
  reach: number | null;
  views: number | null;
}

interface Scheduled {
  id: string;
  message: string | null;
  scheduledTime: string | null;
  createdTime: string | null;
  permalink: string | null;
  picture: string | null;
  type: string | null;
}

/** scheduled: undefined = snapshot from before scheduled posts were read; null = read failed. */
type PageState =
  | { status: "loading" }
  | { status: "ok"; posts: Post[]; scheduled?: Scheduled[] | null; scheduledError?: string }
  | { status: "error"; error: string };
type View = "published" | "scheduled";

type Period = 7 | 30 | 90;
type Kind = "all" | "video" | "photo" | "text";
type SortKey = "new" | "reach" | "views" | "engage";

const PERIODS: Period[] = [7, 30, 90];
const KINDS: Array<{ key: Kind; label: string }> = [
  { key: "all", label: "Mọi loại" },
  { key: "video", label: "Video / Reels" },
  { key: "photo", label: "Ảnh" },
  { key: "text", label: "Chữ / Link" },
];
const BATCH_SIZE = 5; // pages per request (25 posts each)
const CONCURRENCY = 6;
const STALE_MS = 2 * 60 * 60_000;
const PAGE_LIST = 200; // posts rendered at once ("Hiện thêm" for more)
const smallBtn = { padding: "5px 10px", fontSize: 11 } as const;
const fmt = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("vi-VN"));

/** "còn 3 giờ 20 phút" / "còn 2 ngày" until a scheduled time. */
function untilText(iso: string | null, nowMs: number): string {
  if (!iso) return "chưa rõ giờ";
  const m = Math.round((Date.parse(iso) - nowMs) / 60_000);
  if (m <= 0) return "đến giờ đăng";
  if (m < 60) return `còn ${m} phút`;
  if (m < 24 * 60) return `còn ${Math.floor(m / 60)} giờ${m % 60 ? ` ${m % 60} phút` : ""}`;
  return `còn ${Math.round(m / 1440)} ngày`;
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("vi-VN", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

function kindOf(t: string | null): Exclude<Kind, "all"> {
  if (!t) return "text";
  if (/video|reel/i.test(t)) return "video";
  if (/photo/i.test(t)) return "photo";
  return "text";
}

const engage = (p: Post) => p.reactions + p.comments + p.shares;

function pct(cur: number, prev: number): number | null {
  return prev > 0 ? ((cur - prev) / prev) * 100 : null;
}

/** Rating of a group's content: average reach per post vs previous period. */
function rating(change: number | null, prevPosts: number): { label: string; color: string; hint: string } {
  if (change == null || prevPosts < 3) return { label: "Chưa đủ dữ liệu", color: "var(--muted)", hint: "Kỳ trước có dưới 3 bài để so sánh" };
  if (change >= 10) return { label: "Tốt", color: "var(--good)", hint: "Reach trung bình mỗi bài tăng ≥ 10% so với kỳ trước" };
  if (change <= -10) return { label: "Giảm", color: "var(--danger)", hint: "Reach trung bình mỗi bài giảm ≥ 10% so với kỳ trước" };
  return { label: "Ổn định", color: "var(--warn)", hint: "Reach trung bình mỗi bài thay đổi dưới 10%" };
}

async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

export function ContentTab({
  pages,
  groups,
  assignments,
  username,
}: {
  pages: Page[];
  groups: Group[];
  assignments: Record<string, number>;
  username: string | null;
}) {
  const prefKey = username ? `rmf_insight_content_${username}` : null;
  const saved = (() => {
    try {
      return prefKey ? JSON.parse(localStorage.getItem(prefKey) ?? "{}") : {};
    } catch {
      return {};
    }
  })() as { period?: Period; group?: "all" | "none" | number; view?: View; pageId?: string | null };
  const [state, setState] = useState<Record<string, PageState>>({});
  const [savedAt, setSavedAt] = useState<Record<string, number>>({});
  const [booted, setBooted] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [period, setPeriod] = useState<Period>(saved.period && PERIODS.includes(saved.period) ? saved.period : 30);
  const [group, setGroup] = useState<"all" | "none" | number>(saved.group ?? "all");
  // One Page picked → everything below shows that Page only (group filter is set aside).
  const [pageId, setPageId] = useState<string | null>(saved.pageId ?? null);
  const [kind, setKind] = useState<Kind>("all");
  const [view, setView] = useState<View>(saved.view === "scheduled" ? "scheduled" : "published");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortKey>("new");
  const [limit, setLimit] = useState(PAGE_LIST);
  const savedAtRef = useRef(savedAt);
  savedAtRef.current = savedAt;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const loadingRef = useRef(false);
  const lastFullRef = useRef(0);

  function remember(patch: { period?: Period; group?: "all" | "none" | number; view?: View; pageId?: string | null }) {
    try {
      if (prefKey) localStorage.setItem(prefKey, JSON.stringify({ period, group, view, pageId, ...patch }));
    } catch {
      // ignore
    }
  }

  async function fetchPosts(list: Page[]) {
    if (list.length === 0 || loadingRef.current) return;
    loadingRef.current = true;
    const chunks: Page[][] = [];
    for (let i = 0; i < list.length; i += BATCH_SIZE) chunks.push(list.slice(i, i + BATCH_SIZE));
    setState((prev) => {
      const next = { ...prev };
      for (const p of list) if (next[p.id]?.status !== "ok") next[p.id] = { status: "loading" };
      return next;
    });
    let done = 0;
    setProgress({ done: 0, total: list.length });
    const pending: Record<string, PageState> = {};
    const pendingAt: Record<string, number> = {};
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      const batch = { ...pending };
      const at = { ...pendingAt };
      for (const k of Object.keys(pending)) delete pending[k];
      for (const k of Object.keys(pendingAt)) delete pendingAt[k];
      if (Object.keys(batch).length) {
        setState((prev) => {
          const next = { ...prev };
          // A failed refresh keeps the last good posts.
          for (const [k, v] of Object.entries(batch)) if (!(v.status === "error" && prev[k]?.status === "ok")) next[k] = v;
          return next;
        });
      }
      if (Object.keys(at).length) setSavedAt((prev) => ({ ...prev, ...at }));
      setProgress({ done, total: list.length });
    };
    try {
      await runPool(chunks, CONCURRENCY, async (chunk) => {
        let results: Record<string, { posts: Post[]; scheduled?: Scheduled[] | null; scheduledError?: string } | { error: string }> = {};
        let fail = "";
        try {
          const res = await fetch("/api/insight/posts-batch", {
            method: "POST",
            cache: "no-store",
            headers: { "X-Body": encodeBodyHeader({ pages: chunk.map((p) => ({ pageId: p.id, tokens: p.tokenIds })) }) },
          });
          const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          if (res.ok && data.results) results = data.results;
          else fail = data.error ?? `HTTP ${res.status}`;
        } catch (e) {
          fail = e instanceof Error ? e.message : String(e);
        }
        const now = Math.floor(Date.now() / 1000);
        for (const p of chunk) {
          const r = results[p.id];
          if (r && "posts" in r) {
            pending[p.id] = { status: "ok", posts: r.posts, scheduled: r.scheduled ?? null, scheduledError: r.scheduledError };
            pendingAt[p.id] = now;
          } else pending[p.id] = { status: "error", error: (r && "error" in r ? r.error : fail) || "Lỗi" };
        }
        done += chunk.length;
        if (!timer) timer = setTimeout(flush, 150);
      });
    } finally {
      if (timer) clearTimeout(timer);
      flush();
      setProgress(null);
      loadingRef.current = false;
    }
  }

  /** Delete one scheduled post for good; the server refuses it if it has gone live meanwhile. */
  async function deleteScheduled(p: Scheduled & { pageId: string }) {
    const page = pageById.get(p.pageId);
    const text = (p.message ?? "").trim();
    const sure = await confirmDialog({
      title: "Xoá bài đã hẹn giờ",
      message: `${text ? `"${text.slice(0, 160)}${text.length > 160 ? "…" : ""}"` : "Bài không có chữ"} — ${page?.name ?? p.pageId}, hẹn ${p.scheduledTime ? fmtTime(p.scheduledTime) : "không rõ giờ"}. Bài sẽ bị xoá hẳn khỏi Facebook, không khôi phục được.`,
      confirmLabel: "Xoá bài",
      danger: true,
    });
    if (!sure) return;
    let error = "";
    try {
      const res = await postJson("/api/insight/posts-delete", { posts: [{ pageId: p.pageId, postId: p.id, tokens: page?.tokenIds ?? [] }] }, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; results?: Array<{ ok: boolean; error?: string }> };
      const r = data.results?.[0];
      if (!r?.ok) error = r?.error ?? data.error ?? `HTTP ${res.status}`;
    } catch (e) {
      error = `${e instanceof Error ? e.message : e} — bấm "Load nội dung" để xem bài còn không`;
    }
    if (error) return notify.error(`Không xoá được: ${error}`);
    setState((prev) => {
      const s = prev[p.pageId];
      return s?.status === "ok" && s.scheduled ? { ...prev, [p.pageId]: { ...s, scheduled: s.scheduled.filter((x) => x.id !== p.id) } } : prev;
    });
    notify.success("Đã xoá bài hẹn giờ");
  }

  function isStale(): boolean {
    if (Date.now() - lastFullRef.current < STALE_MS) return false;
    const times = Object.values(savedAtRef.current);
    return times.length > 0 && Date.now() / 1000 - Math.min(...times) > STALE_MS / 1000;
  }
  async function loadAll() {
    lastFullRef.current = Date.now();
    await fetchPosts(pagesRef.current);
  }

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/insight/snapshots?kind=posts", { cache: "no-store" });
        const data = (await res.json()) as {
          items?: Record<string, { data: { posts: Post[]; scheduled?: Scheduled[] | null; scheduledError?: string }; fetchedAt: number }>;
        };
        const st: Record<string, PageState> = {};
        const at: Record<string, number> = {};
        for (const [pid, v] of Object.entries(data.items ?? {})) {
          st[pid] = { status: "ok", posts: v.data.posts ?? [], scheduled: v.data.scheduled, scheduledError: v.data.scheduledError };
          // Saved before scheduled posts were read: fetch this page again.
          if (v.data.scheduled !== undefined) at[pid] = v.fetchedAt;
        }
        setState(st);
        setSavedAt(at);
      } catch {
        // nothing saved yet
      }
      setBooted(true);
    })();
  }, []);

  const pagesKey = pages.map((p) => p.id).join(",");
  useEffect(() => {
    if (!booted || pages.length === 0) return;
    if (isStale()) {
      loadAll();
      return;
    }
    fetchPosts(pages.filter((p) => !savedAtRef.current[p.id]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booted, pagesKey]);

  useEffect(() => {
    if (!booted) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible" && isStale()) loadAll();
    }, 5 * 60_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booted]);

  // ---------------------------------------------------------------------------
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const pageById = useMemo(() => new Map(pages.map((p) => [p.id, p])), [pages]);
  const groupOfPage = (pid: string) => (assignments[pid] && groupById.has(assignments[pid]) ? assignments[pid] : null);
  const inGroup = (pid: string, g: "all" | "none" | number) =>
    g === "all" ? true : g === "none" ? groupOfPage(pid) === null : isInGroup(assignments[pid], g, groupById);

  const nowMs = Date.now();
  const curFrom = nowMs - period * 86_400_000;
  const prevFrom = nowMs - 2 * period * 86_400_000;

  /** Posts of a set of pages in [from, to). Previous window counts only pages
   * whose 25 latest posts reach back far enough (complete coverage). */
  function windowStats(pageIds: string[], from: number, to: number, needCoverage: boolean) {
    let posts = 0;
    let reach = 0;
    let withReach = 0;
    let eng = 0;
    for (const pid of pageIds) {
      const s = state[pid];
      if (s?.status !== "ok") continue;
      if (needCoverage) {
        const oldest = s.posts.length ? Math.min(...s.posts.map((p) => Date.parse(p.createdTime))) : Infinity;
        if (s.posts.length >= 25 && oldest > from) continue; // window not fully covered
      }
      for (const p of s.posts) {
        const t = Date.parse(p.createdTime);
        if (t < from || t >= to || (kind !== "all" && kindOf(p.type) !== kind)) continue;
        posts++;
        eng += engage(p);
        if (p.reach != null) {
          reach += p.reach;
          withReach++;
        }
      }
    }
    return { posts, reach, avgReach: withReach ? reach / withReach : 0, avgEngage: posts ? eng / posts : 0 };
  }

  const pagePicked = pageId && pages.some((p) => p.id === pageId) ? pageId : null;
  const scopedIds = pagePicked ? [pagePicked] : pages.filter((p) => inGroup(p.id, group)).map((p) => p.id);
  const cur = windowStats(scopedIds, curFrom, nowMs + 1, false);
  const prev = windowStats(scopedIds, prevFrom, curFrom, true);
  const change = pct(cur.avgReach, prev.avgReach);

  const groupRows = [
    ...orderGroups(groups).map((g) => ({ key: String(g.id), name: groupLabel(g, groupById), color: g.color, ids: pages.filter((p) => inGroup(p.id, g.id)).map((p) => p.id) })),
    { key: "none", name: "Chưa phân nhóm", color: "var(--dim)", ids: pages.filter((p) => groupOfPage(p.id) === null).map((p) => p.id) },
  ]
    .filter((r) => r.ids.length > 0)
    .map((r) => {
      const c = windowStats(r.ids, curFrom, nowMs + 1, false);
      const pv = windowStats(r.ids, prevFrom, curFrom, true);
      const ch = pct(c.avgReach, pv.avgReach);
      return { ...r, cur: c, prev: pv, change: ch, rate: rating(ch, pv.posts) };
    });

  const term = search.trim().toLowerCase();
  const posts = useMemo(() => {
    const out: Array<Post & { pageId: string }> = [];
    for (const pid of scopedIds) {
      const s = state[pid];
      if (s?.status !== "ok") continue;
      for (const p of s.posts) {
        const t = Date.parse(p.createdTime);
        if (t < curFrom) continue;
        if (kind !== "all" && kindOf(p.type) !== kind) continue;
        if (term && !(p.message ?? "").toLowerCase().includes(term) && !(pageById.get(pid)?.name ?? "").toLowerCase().includes(term)) continue;
        out.push({ ...p, pageId: pid });
      }
    }
    const val = (p: Post) =>
      sort === "new" ? Date.parse(p.createdTime) : sort === "reach" ? p.reach ?? -1 : sort === "views" ? p.views ?? -1 : engage(p);
    return out.sort((a, b) => val(b) - val(a));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, scopedIds.join(","), curFrom, kind, term, sort]);

  const postCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const pg of pages) {
      const st = state[pg.id];
      if (st?.status !== "ok") continue;
      m.set(pg.id, st.posts.filter((x) => Date.parse(x.createdTime) >= curFrom).length);
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, pages, curFrom]);

  const scheduledList = useMemo(() => {
    const out: Array<Scheduled & { pageId: string }> = [];
    for (const pid of scopedIds) {
      const s = state[pid];
      if (s?.status !== "ok" || !s.scheduled) continue;
      for (const p of s.scheduled) {
        // Past its time = already published (shows under "Đã đăng" after a reload).
        if (p.scheduledTime && Date.parse(p.scheduledTime) < nowMs - 60_000) continue;
        if (kind !== "all" && kindOf(p.type) !== kind) continue;
        if (term && !(p.message ?? "").toLowerCase().includes(term) && !(pageById.get(pid)?.name ?? "").toLowerCase().includes(term)) continue;
        out.push({ ...p, pageId: pid });
      }
    }
    return out.sort((a, b) => (a.scheduledTime ?? "9").localeCompare(b.scheduledTime ?? "9"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, scopedIds.join(","), kind, term, Math.floor(nowMs / 60_000)]);
  const schedReadIds = scopedIds.filter((id) => {
    const s = state[id];
    return s?.status === "ok" && Array.isArray(s.scheduled);
  });
  const schedErrorIds = scopedIds.filter((id) => {
    const s = state[id];
    return s?.status === "ok" && s.scheduled === null;
  });
  const pagesWithSched = new Set(scheduledList.map((p) => p.pageId));
  const in24h = new Set(scheduledList.filter((p) => p.scheduledTime && Date.parse(p.scheduledTime) - nowMs < 86_400_000).map((p) => p.pageId));
  const nextPost = scheduledList.find((p) => p.scheduledTime);

  const loaded = scopedIds.filter((id) => state[id]?.status === "ok").length;
  const errors = scopedIds.filter((id) => state[id]?.status === "error").length;
  const times = scopedIds.map((id) => savedAt[id]).filter((t): t is number => !!t);
  const updated = times.length
    ? new Date(Math.min(...times) * 1000).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })
    : null;
  const changeColor = change == null ? undefined : change >= 0 ? "var(--good)" : "var(--danger)";

  if (pages.length === 0) {
    return (
      <div className="card empty-state">
        <FileText size={28} aria-hidden="true" />
        <h3>Chưa có Trang nào để xem bài</h3>
        <p>Thêm token ở tab “Quản lý token”; bài viết của các Trang sẽ hiện ở đây.</p>
      </div>
    );
  }

  return (
    <>
      <div className="content-tools" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <div className="btn-group" role="tablist" aria-label="Bài đã đăng / đã lên lịch">
          {(
            [
              ["published", "Đã đăng"],
              ["scheduled", `Đã lên lịch (${scheduledList.length})`],
            ] as Array<[View, string]>
          ).map(([v, l]) => (
            <button
              key={v}
              role="tab"
              aria-selected={view === v}
              className={`btn-seg${view === v ? " active" : ""}`}
              onClick={() => {
                setView(v);
                remember({ view: v });
              }}
            >
              {l}
            </button>
          ))}
        </div>
        <select
          className="input"
          aria-label="Xem theo nhóm"
          value={String(group)}
          onChange={(e) => {
            const v = e.target.value === "all" || e.target.value === "none" ? e.target.value : Number(e.target.value);
            setGroup(v);
            setPageId(null);
            setLimit(PAGE_LIST);
            remember({ group: v, pageId: null });
          }}
          style={{ padding: "4px 28px 4px 8px", fontSize: 12, width: "auto", maxWidth: 240 }}
        >
          <option value="all">Tất cả nhóm ({pages.length} Trang)</option>
          {orderGroups(groups).map((g) => (
            <option key={g.id} value={g.id}>
              {groupLabel(g, groupById)}
            </option>
          ))}
          <option value="none">Chưa phân nhóm</option>
        </select>
        <PagePicker
          pages={pages}
          value={pagePicked}
          counts={postCounts}
          onChange={(id) => {
            setPageId(id);
            setLimit(PAGE_LIST);
            remember({ pageId: id });
          }}
        />
        {view === "published" && <div className="btn-group" role="tablist" aria-label="Khoảng thời gian">
          {PERIODS.map((p) => (
            <button
              key={p}
              role="tab"
              aria-selected={period === p}
              className={`btn-seg${period === p ? " active" : ""}`}
              onClick={() => {
                setPeriod(p);
                remember({ period: p });
              }}
            >
              {p} ngày
            </button>
          ))}
        </div>}
        <select className="input" aria-label="Loại bài" value={kind} onChange={(e) => setKind(e.target.value as Kind)} style={{ padding: "4px 8px", fontSize: 12, width: "auto" }}>
          {KINDS.map((k) => (
            <option key={k.key} value={k.key}>
              {k.label}
            </option>
          ))}
        </select>
        <input className="input" placeholder="Tìm theo nội dung hoặc tên Trang" data-search value={search} onChange={(e) => setSearch(e.target.value)} style={{ flex: "1 1 180px", maxWidth: 260 }} />
        <span style={{ flex: 1 }} />
        <span className="mono" style={{ fontSize: 11, color: "var(--muted)" }} title="Tự động cập nhật khi số liệu cũ hơn 2 giờ">
          {updated ? `Cập nhật ${updated}` : "Chưa tải"}
        </span>
        <button className="btn btn-primary" style={smallBtn} onClick={() => loadAll()} disabled={!!progress}>
          <RefreshCw size={14} aria-hidden="true" className={progress ? "spin" : undefined} />
          {progress ? `Đang tải ${progress.done}/${progress.total}…` : "Load nội dung"}
        </button>
      </div>

      {view === "scheduled" ? (
        <ScheduledView
          list={scheduledList}
          pageById={pageById}
          groupOf={(pid) => {
            const gid = groupOfPage(pid);
            return gid ? groupById.get(gid) ?? null : null;
          }}
          nowMs={nowMs}
          readCount={schedReadIds.length}
          scopeCount={scopedIds.length}
          errorCount={schedErrorIds.length}
          firstError={schedErrorIds.length ? (state[schedErrorIds[0]] as { scheduledError?: string }).scheduledError ?? null : null}
          pagesWithSched={pagesWithSched.size}
          pagesNo24h={schedReadIds.filter((id) => !in24h.has(id)).length}
          nextPost={nextPost ?? null}
          loading={!!progress}
          onDelete={deleteScheduled}
        />
      ) : (
      <>
      <div className="kpi-grid insight-kpis">
        <div className="kpi">
          <span className="kpi-label">Bài viết {period} ngày</span>
          <span className="kpi-num insight-num">{fmt(cur.posts)}</span>
          <span className="kpi-sub insight-sub">
            {loaded}/{scopedIds.length} Trang đã tải{errors ? ` · ${errors} lỗi` : ""} · 25 bài gần nhất / Trang
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Tổng reach các bài</span>
          <span className="kpi-num insight-num">{fmt(cur.reach)}</span>
          <span className="kpi-sub insight-sub">Người xem riêng biệt, cộng các bài</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Reach TB / bài</span>
          <span className="kpi-num insight-num">{fmt(Math.round(cur.avgReach))}</span>
          <span className="kpi-sub insight-sub" style={{ color: changeColor }}>
            {change == null ? "Chưa đủ dữ liệu kỳ trước" : `${change >= 0 ? "+" : "−"}${Math.abs(change).toFixed(1)}% so với ${period} ngày trước`}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Tương tác TB / bài</span>
          <span className="kpi-num insight-num">{fmt(Math.round(cur.avgEngage))}</span>
          <span className="kpi-sub insight-sub">Cảm xúc + bình luận + chia sẻ</span>
        </div>
      </div>

      {group === "all" && !pagePicked && groupRows.length > 0 && (
        <section className="section" style={{ marginBottom: 16 }}>
          <div className="section-label" style={{ marginBottom: 8 }}>
            Hiệu suất nội dung theo nhóm — reach trung bình mỗi bài {period} ngày qua so với {period} ngày trước đó
          </div>
          <div className="table-wrap">
            <table className="table insight-content-groups">
              <thead>
                <tr>
                  <th>Nhóm</th>
                  <th className="right">Trang</th>
                  <th className="right">Bài</th>
                  <th className="right">Reach TB / bài</th>
                  <th className="right">Kỳ trước</th>
                  <th className="right">Thay đổi</th>
                  <th className="right">Tương tác TB</th>
                  <th>Đánh giá</th>
                </tr>
              </thead>
              <tbody>
                {groupRows.map((r) => (
                  <tr key={r.key} style={{ cursor: r.key === "none" ? "default" : "pointer" }} onClick={() => r.key !== "none" && setGroup(Number(r.key))}>
                    <td>
                      <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                        <span style={{ width: 9, height: 9, borderRadius: "50%", background: r.color }} />
                        {r.name}
                      </span>
                    </td>
                    <td className="right insight-num">{r.ids.length}</td>
                    <td className="right insight-num">{fmt(r.cur.posts)}</td>
                    <td className="right insight-num">{fmt(Math.round(r.cur.avgReach))}</td>
                    <td className="right insight-num" style={{ color: "var(--muted)" }}>
                      {r.prev.posts ? fmt(Math.round(r.prev.avgReach)) : "—"}
                    </td>
                    <td className="right insight-num" style={{ color: r.change == null ? "var(--dim)" : r.change >= 0 ? "var(--good)" : "var(--danger)" }}>
                      {r.change == null ? "—" : `${r.change >= 0 ? "+" : "−"}${Math.abs(r.change).toFixed(1)}%`}
                    </td>
                    <td className="right insight-num">{fmt(Math.round(r.cur.avgEngage))}</td>
                    <td>
                      <span className="pill" title={r.rate.hint} style={{ color: r.rate.color, borderColor: "currentColor" }}>
                        {r.rate.label}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8, flexWrap: "wrap" }}>
        <span className="section-label">{posts.length} bài</span>
        <span style={{ flex: 1 }} />
        <span className="section-label">Sắp xếp</span>
        <div className="btn-group" role="tablist" aria-label="Sắp xếp bài">
          {(
            [
              ["new", "Mới nhất"],
              ["reach", "Reach"],
              ["views", "Lượt xem"],
              ["engage", "Tương tác"],
            ] as Array<[SortKey, string]>
          ).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={sort === k} className={`btn-seg${sort === k ? " active" : ""}`} onClick={() => setSort(k)}>
              {l}
            </button>
          ))}
        </div>
      </div>

      <div className="m-list only-phone">
        {posts.slice(0, limit).map((p) => {
          const pg = pageById.get(p.pageId);
          return (
            <a key={p.id} className="m-post" href={p.permalink ?? undefined} target="_blank" rel="noreferrer">
              {p.picture ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.picture} alt="" loading="lazy" className="m-post-img" />
              ) : (
                <span className="m-post-img" />
              )}
              <span className="m-post-body">
                <span className="m-post-msg">{p.message || "(không có chữ)"}</span>
                <span className="m-meta">
                  {pg?.name ?? p.pageId} · {new Date(p.createdTime).toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                </span>
                <span className="m-post-stats">
                  <span><b>{fmt(p.reach)}</b> reach</span>
                  <span><b>{fmt(p.views)}</b> xem</span>
                  <span><b>{fmt(engage(p))}</b> tương tác</span>
                </span>
              </span>
            </a>
          );
        })}
        {posts.length === 0 && (
          <div className="card" style={{ color: "var(--muted)", fontSize: 13 }}>
            {progress ? "Đang tải bài viết…" : `Không có bài nào trong ${period} ngày qua.`}
          </div>
        )}
      </div>
      <div className="table-wrap insight-table-wrap only-wide">
        <table className="table insight-posts">
          <thead>
            <tr>
              <th style={{ width: 64 }} />
              <th>Bài viết</th>
              <th className="right">Reach</th>
              <th className="right">Lượt xem</th>
              <th className="right">Cảm xúc</th>
              <th className="right">Bình luận</th>
              <th className="right">Chia sẻ</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {posts.slice(0, limit).map((p) => {
              const pg = pageById.get(p.pageId);
              const gid = groupOfPage(p.pageId);
              const g = gid ? groupById.get(gid) : null;
              return (
                <tr key={p.id}>
                  <td>
                    {p.picture ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.picture} alt="" width={56} height={56} loading="lazy" style={{ objectFit: "cover", borderRadius: 6, display: "block", background: "var(--bg-3)" }} />
                    ) : (
                      <div style={{ width: 56, height: 56, borderRadius: 6, background: "var(--bg-3)" }} />
                    )}
                  </td>
                  <td style={{ maxWidth: 420 }}>
                    <div className="insight-post-msg" title={p.message ?? ""}>
                      {p.message || <span style={{ color: "var(--dim)" }}>(không có chữ)</span>}
                    </div>
                    <div className="mono" style={{ fontSize: 12, color: "var(--muted)", marginTop: 4, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                      {g && <span style={{ width: 7, height: 7, borderRadius: "50%", background: g.color }} title={g.name} />}
                      <span>{pg?.name ?? p.pageId}</span>
                      <span>·</span>
                      <span>{new Date(p.createdTime).toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>
                      <span>·</span>
                      <span>{KINDS.find((k) => k.key === kindOf(p.type))?.label}</span>
                    </div>
                  </td>
                  <td className="right insight-num">{fmt(p.reach)}</td>
                  <td className="right insight-num">{fmt(p.views)}</td>
                  <td className="right insight-num">{fmt(p.reactions)}</td>
                  <td className="right insight-num">{fmt(p.comments)}</td>
                  <td className="right insight-num">{fmt(p.shares)}</td>
                  <td className="right">
                    {p.permalink && (
                      <a href={p.permalink} target="_blank" rel="noreferrer" className="btn" style={{ padding: "3px 8px", fontSize: 12, textDecoration: "none" }}>
                        Mở <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {posts.length === 0 && (
          <div style={{ padding: 18, color: "var(--muted)", fontSize: 12 }}>
            {progress ? "Đang tải bài viết…" : `Không có bài nào trong ${period} ngày qua.`}
          </div>
        )}
      </div>
      {posts.length > limit && (
        <div style={{ textAlign: "center", marginTop: 10 }}>
          <button className="btn" style={smallBtn} onClick={() => setLimit((l) => l + PAGE_LIST)}>
            Hiện thêm ({posts.length - limit} bài)
          </button>
        </div>
      )}
      </>
      )}
    </>
  );
}

function ScheduledView(props: {
  list: Array<Scheduled & { pageId: string }>;
  pageById: Map<string, Page>;
  groupOf: (pageId: string) => Group | null;
  nowMs: number;
  readCount: number;
  scopeCount: number;
  errorCount: number;
  firstError: string | null;
  pagesWithSched: number;
  pagesNo24h: number;
  nextPost: (Scheduled & { pageId: string }) | null;
  loading: boolean;
  onDelete: (p: Scheduled & { pageId: string }) => Promise<void>;
}) {
  const { list, pageById, nowMs } = props;
  const [limit, setLimit] = useState(PAGE_LIST);
  const [deleting, setDeleting] = useState<string | null>(null);
  return (
    <>
      <div className="kpi-grid insight-kpis">
        <div className="kpi">
          <span className="kpi-label">Bài đã lên lịch</span>
          <span className="kpi-num insight-num">{fmt(list.length)}</span>
          <span className="kpi-sub insight-sub">
            {props.readCount}/{props.scopeCount} Trang đã đọc lịch{props.errorCount ? ` · ${props.errorCount} không đọc được` : ""}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Trang có lịch đăng</span>
          <span className="kpi-num insight-num">{fmt(props.pagesWithSched)}</span>
          <span className="kpi-sub insight-sub">trên {props.readCount} Trang đã đọc</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Bài sắp lên tiếp theo</span>
          <span className="kpi-num insight-num" style={{ fontSize: 18 }}>{props.nextPost?.scheduledTime ? fmtTime(props.nextPost.scheduledTime) : "—"}</span>
          <span className="kpi-sub insight-sub">
            {props.nextPost ? `${pageById.get(props.nextPost.pageId)?.name ?? props.nextPost.pageId} · ${untilText(props.nextPost.scheduledTime, nowMs)}` : "Chưa có bài nào lên lịch"}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Trang trống lịch 24 giờ tới</span>
          <span className="kpi-num insight-num" style={{ color: props.pagesNo24h ? "var(--warn)" : undefined }}>{fmt(props.pagesNo24h)}</span>
          <span className="kpi-sub insight-sub">Không có bài nào lên trong 24 giờ tới</span>
        </div>
      </div>

      {props.errorCount > 0 && (
        <div className="card" style={{ padding: "10px 14px", marginBottom: 12, fontSize: 12, color: "var(--muted)" }}>
          {props.errorCount} Trang không đọc được bài lên lịch{props.firstError ? ` (${props.firstError})` : ""}. Token cần quyền <b>pages_read_engagement</b> trên Trang đó.
        </div>
      )}

      <div className="table-wrap insight-table-wrap">
        <table className="table insight-posts insight-scheduled">
          <thead>
            <tr>
              <th style={{ width: 64 }} />
              <th>Bài viết</th>
              <th>Lên lịch lúc</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.slice(0, limit).map((p) => {
              const pg = pageById.get(p.pageId);
              const g = props.groupOf(p.pageId);
              const soon = p.scheduledTime && Date.parse(p.scheduledTime) - nowMs < 3 * 3_600_000;
              return (
                <tr key={p.id}>
                  <td>
                    {p.picture ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.picture} alt="" width={56} height={56} loading="lazy" style={{ objectFit: "cover", borderRadius: 6, display: "block", background: "var(--bg-3)" }} />
                    ) : (
                      <div style={{ width: 56, height: 56, borderRadius: 6, background: "var(--bg-3)" }} />
                    )}
                  </td>
                  <td style={{ maxWidth: 460 }}>
                    <div className="insight-post-msg" title={p.message ?? ""}>
                      {p.message || <span style={{ color: "var(--dim)" }}>(không có chữ)</span>}
                    </div>
                    <div className="mono" style={{ fontSize: 12, color: "var(--muted)", marginTop: 4, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                      {g && <span style={{ width: 7, height: 7, borderRadius: "50%", background: g.color }} title={g.name} />}
                      <span>{pg?.name ?? p.pageId}</span>
                      <span>·</span>
                      <span>{KINDS.find((k) => k.key === kindOf(p.type))?.label}</span>
                    </div>
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <div className="insight-num">{p.scheduledTime ? fmtTime(p.scheduledTime) : "—"}</div>
                    <div className="mono" style={{ fontSize: 12, color: soon ? "var(--warn)" : "var(--muted)", marginTop: 2 }}>{untilText(p.scheduledTime, nowMs)}</div>
                  </td>
                  <td className="right">
                    {p.permalink && (
                      <a href={p.permalink} target="_blank" rel="noreferrer" className="btn" style={{ padding: "3px 8px", fontSize: 12, textDecoration: "none" }}>
                        Mở <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    )}
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: "3px 8px", fontSize: 12, marginLeft: 6, color: "var(--danger)" }}
                      disabled={deleting !== null}
                      onClick={async () => {
                        setDeleting(p.id);
                        try { await props.onDelete(p); } finally { setDeleting(null); }
                      }}
                    >
                      <Trash2 size={12} aria-hidden="true" /> Xoá
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {list.length === 0 && (
          <div style={{ padding: 18, color: "var(--muted)", fontSize: 12 }}>
            {props.loading ? "Đang tải lịch đăng…" : props.readCount === 0 ? "Chưa đọc lịch đăng — bấm ⟳ Load nội dung." : "Không có bài nào đang lên lịch."}
          </div>
        )}
      </div>
      {list.length > limit && (
        <div style={{ textAlign: "center", marginTop: 10 }}>
          <button className="btn" style={smallBtn} onClick={() => setLimit((l) => l + PAGE_LIST)}>
            Hiện thêm ({list.length - limit} bài)
          </button>
        </div>
      )}
    </>
  );
}

/** Vietnamese-friendly search key: lower case, no diacritics, đ → d. */
const fold = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "d").toLowerCase();

/** Pick one Page to look at, with a search box (accent-insensitive). */
function PagePicker({
  pages,
  value,
  counts,
  onChange,
}: {
  pages: Page[];
  value: string | null;
  counts: Map<string, number>;
  onChange: (id: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setQ("");
    // Next tick: the input exists now.
    setTimeout(() => inputRef.current?.focus(), 0);
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const term = fold(q.trim());
  const list = useMemo(
    () =>
      pages
        .filter((p) => !term || fold(p.name).includes(term) || p.id.includes(term))
        .sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || a.name.localeCompare(b.name, "vi")),
    [pages, term, counts],
  );
  const current = value ? pages.find((p) => p.id === value) : null;
  const pick = (id: string | null) => {
    onChange(id);
    setOpen(false);
  };

  return (
    <div className="pagepick" ref={ref}>
      <button type="button" className={`btn pagepick-btn${current ? " picked" : ""}`} aria-expanded={open} aria-haspopup="listbox" onClick={() => setOpen((v) => !v)}>
        <span className="pagepick-label">{current ? current.name : `Tất cả Trang (${pages.length})`}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className="pagepick-pop" role="dialog" aria-label="Chọn Trang">
          <label className="search-field pagepick-search">
            <Search size={16} aria-hidden="true" />
            <input ref={inputRef} autoFocus type="search" placeholder="Tìm Trang theo tên hoặc ID" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Tìm Trang" />
          </label>
          <ul className="pagepick-list" role="listbox" aria-label="Danh sách Trang">
            {!term && (
              <li role="option" aria-selected={!value}>
                <button type="button" className="pagepick-item" onClick={() => pick(null)}>
                  <span className="pagepick-name">Tất cả Trang</span>
                  {!value && <Check size={16} aria-hidden="true" />}
                </button>
              </li>
            )}
            {list.slice(0, 200).map((p) => (
              <li key={p.id} role="option" aria-selected={value === p.id}>
                <button type="button" className="pagepick-item" onClick={() => pick(p.id)}>
                  <span className="pagepick-name">{p.name}</span>
                  <span className="pagepick-count">{counts.has(p.id) ? `${counts.get(p.id)} bài` : "—"}</span>
                  {value === p.id && <Check size={16} aria-hidden="true" />}
                </button>
              </li>
            ))}
            {list.length === 0 && <li className="pagepick-empty">Không có Trang nào khớp “{q.trim()}”.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
