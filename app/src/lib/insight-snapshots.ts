// Persisted Insight results (table insight_snapshots) — what the Insight
// screen shows on load without calling Graph.

import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { insightSnapshots } from "@/lib/db/schema";

export type SnapshotKind = "reach" | "pages" | "posts" | "earnings";

// D1 caps bound parameters at 100 per statement: 5 per row → 18 rows/insert.
const ROWS_PER_INSERT = 18;

export async function saveSnapshots(
  ownerId: number,
  kind: SnapshotKind,
  entries: Array<{ key: string; data: unknown }>,
): Promise<void> {
  if (entries.length === 0) return;
  const fetchedAt = Math.floor(Date.now() / 1000);
  for (let i = 0; i < entries.length; i += ROWS_PER_INSERT) {
    await db
      .insert(insightSnapshots)
      .values(
        entries.slice(i, i + ROWS_PER_INSERT).map((e) => ({
          ownerUserId: ownerId,
          kind,
          key: e.key,
          data: JSON.stringify(e.data),
          fetchedAt,
        })),
      )
      .onConflictDoUpdate({
        target: [insightSnapshots.ownerUserId, insightSnapshots.kind, insightSnapshots.key],
        set: { data: sql`excluded.data`, fetchedAt: sql`excluded.fetched_at` },
      });
  }
}

export async function loadSnapshots(
  ownerId: number,
  kind: SnapshotKind,
): Promise<Record<string, { data: unknown; fetchedAt: number }>> {
  const rows = await db
    .select({ key: insightSnapshots.key, data: insightSnapshots.data, fetchedAt: insightSnapshots.fetchedAt })
    .from(insightSnapshots)
    .where(and(eq(insightSnapshots.ownerUserId, ownerId), eq(insightSnapshots.kind, kind)));
  const out: Record<string, { data: unknown; fetchedAt: number }> = {};
  for (const r of rows) {
    try {
      out[r.key] = { data: JSON.parse(r.data), fetchedAt: r.fetchedAt };
    } catch {
      // skip a corrupt row
    }
  }
  return out;
}

/** One saved result, or null when it was never saved (or is corrupt). */
export async function loadSnapshot(ownerId: number, kind: SnapshotKind, key: string): Promise<unknown> {
  const [row] = await db
    .select({ data: insightSnapshots.data })
    .from(insightSnapshots)
    .where(and(eq(insightSnapshots.ownerUserId, ownerId), eq(insightSnapshots.kind, kind), eq(insightSnapshots.key, key)));
  try {
    return row ? JSON.parse(row.data) : null;
  } catch {
    return null;
  }
}

/** Take deleted posts out of a Page's saved "posts" lists; the time they were read stays. */
export async function forgetPosts(ownerId: number, pageId: string, ids: string[]): Promise<void> {
  const data = (await loadSnapshot(ownerId, "posts", pageId)) as Record<string, unknown> | null;
  if (!data) return;
  for (const k of ["posts", "scheduled"]) {
    if (Array.isArray(data[k])) data[k] = (data[k] as Array<{ id: string }>).filter((p) => !ids.includes(p.id));
  }
  await db
    .update(insightSnapshots)
    .set({ data: JSON.stringify(data) })
    .where(and(eq(insightSnapshots.ownerUserId, ownerId), eq(insightSnapshots.kind, "posts"), eq(insightSnapshots.key, pageId)));
}

export async function deleteSnapshot(ownerId: number, kind: SnapshotKind, key: string): Promise<void> {
  await db
    .delete(insightSnapshots)
    .where(and(eq(insightSnapshots.ownerUserId, ownerId), eq(insightSnapshots.kind, kind), eq(insightSnapshots.key, key)));
}
