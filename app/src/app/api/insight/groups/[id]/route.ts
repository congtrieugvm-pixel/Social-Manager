import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { insightPageAssignments, insightPageGroups } from "@/lib/db/schema";
import { getOwnerId } from "@/lib/scope";
import { readBody } from "@/lib/req-body";
import { GROUP_COLUMNS, parentError } from "@/lib/page-groups-db";
import { errorResponse, parseId } from "../../_util";

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

// PATCH { name?, color?, parentId? } — parentId null makes it a top-level group.
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const ownerId = await getOwnerId();
    const id = parseId((await ctx.params).id);
    if (!id) return NextResponse.json({ error: "id không hợp lệ" }, { status: 400 });
    const body = await readBody<{ name?: string; color?: string; parentId?: number | null }>(req);
    const patch: { name?: string; color?: string; parentId?: number | null } = {};
    if (body.name !== undefined) {
      const name = body.name.trim();
      if (!name) return NextResponse.json({ error: "Tên nhóm không được trống" }, { status: 400 });
      if (name.length > 60) return NextResponse.json({ error: "Tên nhóm tối đa 60 ký tự" }, { status: 400 });
      patch.name = name;
    }
    if (body.color !== undefined) {
      if (!COLOR_RE.test(body.color)) return NextResponse.json({ error: "Màu không hợp lệ" }, { status: 400 });
      patch.color = body.color;
    }
    if (body.parentId !== undefined) {
      const bad = body.parentId === null ? null : await parentError(ownerId, body.parentId, id);
      if (bad) return NextResponse.json({ error: bad }, { status: 400 });
      patch.parentId = body.parentId;
    }
    if (!Object.keys(patch).length) return NextResponse.json({ error: "Không có gì để sửa" }, { status: 400 });
    const rows = await db
      .update(insightPageGroups)
      .set(patch)
      .where(and(eq(insightPageGroups.id, id), eq(insightPageGroups.ownerUserId, ownerId)))
      .returning(GROUP_COLUMNS);
    if (!rows.length) return NextResponse.json({ error: "Không tìm thấy nhóm" }, { status: 404 });
    return NextResponse.json({ group: rows[0] });
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE — the group's pages become "Chưa phân nhóm"; its child groups keep
// their pages and become top-level groups.
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const ownerId = await getOwnerId();
    const id = parseId((await ctx.params).id);
    if (!id) return NextResponse.json({ error: "id không hợp lệ" }, { status: 400 });
    // First, so a name clash with a top-level group stops here with nothing deleted.
    try {
      await db
        .update(insightPageGroups)
        .set({ parentId: null })
        .where(and(eq(insightPageGroups.parentId, id), eq(insightPageGroups.ownerUserId, ownerId)));
    } catch (e) {
      // drizzle may wrap the driver error; the constraint text is then in `cause`.
      if (!/UNIQUE constraint/i.test(`${e} ${(e as { cause?: unknown })?.cause ?? ""}`)) throw e;
      return NextResponse.json({ error: "Một nhóm con trùng tên với nhóm khác ở ngoài — hãy đổi tên nhóm con trước khi xóa nhóm mẹ" }, { status: 409 });
    }
    // Explicit delete of assignments too: don't rely on FK cascade being on.
    await db
      .delete(insightPageAssignments)
      .where(and(eq(insightPageAssignments.groupId, id), eq(insightPageAssignments.ownerUserId, ownerId)));
    const rows = await db
      .delete(insightPageGroups)
      .where(and(eq(insightPageGroups.id, id), eq(insightPageGroups.ownerUserId, ownerId)))
      .returning({ id: insightPageGroups.id });
    if (!rows.length) return NextResponse.json({ error: "Không tìm thấy nhóm" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
