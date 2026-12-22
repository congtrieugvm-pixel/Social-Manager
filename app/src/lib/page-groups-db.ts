import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { insightPageGroups } from "@/lib/db/schema";

export const GROUP_COLUMNS = {
  id: insightPageGroups.id,
  name: insightPageGroups.name,
  color: insightPageGroups.color,
  parentId: insightPageGroups.parentId,
};

/** Why `parentId` can't be the parent of `groupId` (null = a new group); null when it can. */
export async function parentError(ownerId: number, parentId: unknown, groupId: number | null): Promise<string | null> {
  if (typeof parentId !== "number" || !Number.isInteger(parentId) || parentId <= 0) return "Nhóm mẹ không hợp lệ";
  if (parentId === groupId) return "Nhóm không thể là nhóm con của chính nó";
  const [parent] = await db
    .select({ parentId: insightPageGroups.parentId })
    .from(insightPageGroups)
    .where(and(eq(insightPageGroups.id, parentId), eq(insightPageGroups.ownerUserId, ownerId)));
  if (!parent) return "Không tìm thấy nhóm mẹ";
  if (parent.parentId !== null) return "Nhóm con không thể chứa nhóm con khác";
  if (groupId !== null) {
    const [child] = await db
      .select({ id: insightPageGroups.id })
      .from(insightPageGroups)
      .where(and(eq(insightPageGroups.parentId, groupId), eq(insightPageGroups.ownerUserId, ownerId)))
      .limit(1);
    if (child) return "Nhóm đang có nhóm con nên không thể chuyển vào nhóm khác";
  }
  return null;
}
