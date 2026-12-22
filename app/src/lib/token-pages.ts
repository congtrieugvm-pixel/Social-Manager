// Merge a token's freshly read page list with the saved one: which pages are
// new, which are gone, and when each page first showed up under the token.
// Facebook doesn't tell when access was granted, so `addedAt` is the time we
// first saw the page. Pure — no DB, no Graph.

export interface TokenPage {
  id: string;
  name: string;
  /** Unix seconds; absent for pages already there on the token's first read. */
  addedAt?: number;
}

export function mergeTokenPages(
  prev: TokenPage[] | null,
  fresh: Array<{ id: string; name: string }>,
  opts: { now: number; partial?: boolean },
): { pages: TokenPage[]; added: TokenPage[]; removed: TokenPage[] } {
  const before = new Map((prev ?? []).map((p) => [p.id, p]));
  const added: TokenPage[] = [];
  const pages = fresh.map(({ id, name }) => {
    const old = before.get(id);
    const addedAt = old ? old.addedAt : prev ? opts.now : undefined;
    const page: TokenPage = addedAt ? { id, name, addedAt } : { id, name };
    if (prev && !old) added.push(page);
    return page;
  });
  const freshIds = new Set(fresh.map((p) => p.id));
  const missing = (prev ?? []).filter((p) => !freshIds.has(p.id));
  // Part of the read failed: a missing page isn't proof that access was lost,
  // and dropping it would make it look "new" on the next read.
  if (opts.partial) return { pages: [...pages, ...missing], added, removed: [] };
  return { pages, added, removed: missing };
}
