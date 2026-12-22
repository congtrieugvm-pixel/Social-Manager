// Page groups form at most two levels: a parent group ("nhóm mẹ") and its child
// groups ("nhóm con"). A page sits in one group; looking at a parent also covers
// the pages of its children. Pure helpers, shared by the Insight tabs and server.

export interface PageGroup {
  id: number;
  name: string;
  color: string;
  parentId: number | null;
}

type Node = Pick<PageGroup, "id" | "name" | "parentId">;

/** Parent id, or null for a top-level group (or one whose parent is gone). */
export function parentIdOf(g: Pick<Node, "parentId">, byId: ReadonlyMap<number, unknown>): number | null {
  return g.parentId !== null && byId.has(g.parentId) ? g.parentId : null;
}

/** "Mẹ / Con" for a child group, the plain name otherwise. */
export function groupLabel(g: Node, byId: ReadonlyMap<number, Node>): string {
  const pid = parentIdOf(g, byId);
  return pid === null ? g.name : `${byId.get(pid)!.name} / ${g.name}`;
}

/** Each parent followed by its children, both in name order. */
export function orderGroups<T extends Node>(groups: T[]): T[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const sorted = [...groups].sort((a, b) => a.name.localeCompare(b.name, "vi"));
  return sorted
    .filter((g) => parentIdOf(g, byId) === null)
    .flatMap((g) => [g, ...sorted.filter((c) => parentIdOf(c, byId) === g.id)]);
}

/** Is a page assigned to `assigned` inside group `target` (itself or one of its children)? */
export function isInGroup(assigned: number | undefined, target: number, byId: ReadonlyMap<number, Pick<Node, "parentId">>): boolean {
  return assigned !== undefined && (assigned === target || byId.get(assigned)?.parentId === target);
}
