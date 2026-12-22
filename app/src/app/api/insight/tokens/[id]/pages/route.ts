import { NextResponse } from "next/server";
import { getOwnerId } from "@/lib/scope";
import { loadCandidates, setTokenError } from "@/lib/insight-tokens";
import {
  fetchBusinessPages,
  fetchMeAccounts,
  graphFetch,
  mapTokenErrorToVi,
  parseGraphError,
  type FbPage,
} from "@/lib/facebook";
import { rememberPageToken } from "@/lib/page-reach";
import { mergeTokenPages, type TokenPage } from "@/lib/token-pages";
import { loadSnapshot, saveSnapshots } from "@/lib/insight-snapshots";
import { errorResponse, parseId } from "../../../_util";

// GET → { pages, added, removed, fetchedAt } — pages ({ id, name, addedAt? }) this
// token can read and what changed since the last read, live from
// Graph (classic + Business Manager). One request per token keeps each Worker
// invocation far under the subrequest cap. A page token lists just its page.
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  let tokenId: number | null = null;
  try {
    const ownerId = await getOwnerId();
    tokenId = parseId((await ctx.params).id);
    const [c] = tokenId ? await loadCandidates(ownerId, [tokenId]) : [];
    if (!c) return NextResponse.json({ error: "Không tìm thấy token" }, { status: 404 });

    if (c.kind === "page") {
      // Ask Facebook too, so a reload also tells whether the token still works.
      const me = await graphFetch<{ id: string; name: string }>("/me?fields=id,name", c.token);
      return NextResponse.json(await saveList(ownerId, c.tokenId, [{ id: me.id, name: me.name }], false));
    }

    const byId = new Map<string, FbPage>();
    for (const p of await fetchMeAccounts(c.token)) byId.set(p.id, p);
    const biz = await fetchBusinessPages(c.token);
    for (const p of biz.pages) if (!byId.has(p.id)) byId.set(p.id, p);

    const pages = [...byId.values()].map((p) => {
      if (p.access_token) rememberPageToken(c.tokenId, p.id, p.access_token);
      return { id: p.id, name: p.name };
    });
    return NextResponse.json(await saveList(ownerId, c.tokenId, pages, biz.transient));
  } catch (e) {
    const info = parseGraphError(e);
    if (info.code === null && !(e as { graph?: unknown })?.graph) return errorResponse(e);
    const message = mapTokenErrorToVi(info);
    if (tokenId) await setTokenError(tokenId, message).catch(() => {});
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

async function saveList(ownerId: number, tokenId: number, fresh: Array<{ id: string; name: string }>, partial: boolean) {
  const key = `t:${tokenId}`;
  const saved = await loadSnapshot(ownerId, "pages", key);
  const now = Math.floor(Date.now() / 1000);
  const merged = mergeTokenPages(Array.isArray(saved) ? (saved as TokenPage[]) : null, fresh, { now, partial });
  await setTokenError(tokenId, null);
  await saveSnapshots(ownerId, "pages", [{ key, data: merged.pages }]);
  return { ...merged, partial, fetchedAt: now };
}
