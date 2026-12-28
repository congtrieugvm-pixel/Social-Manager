// "Chọn file": the videos of a posting folder on the Windows machine, and which account posts which.

export interface FolderFile { name: string; size: number }
/** Stored in browser_jobs.result while the machine sends the list in parts. */
export interface FolderListing { parts: number; files: FolderFile[]; total: number; used: number }

/** A plain video file name (no path), as the agent lists it. */
export const isVideoName = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 255 && !/[\\/:*?"<>|\u0000-\u001f]/.test(v) && /.\.(mp4|mov|webm)$/i.test(v);

export function cleanFolderFiles(value: unknown): FolderFile[] {
  if (!Array.isArray(value)) return [];
  return value.filter((f): f is FolderFile => !!f && typeof f === "object" && isVideoName(f.name) && Number.isSafeInteger(f.size) && f.size >= 0)
    .map((f) => ({ name: f.name, size: f.size }));
}

/** Files per account, in posting order. */
export type FilePicks = Record<number, string[]>;
export const MAX_FILES_PER_ACCOUNT = 10;

/** Which account has each file. */
export function fileOwners(picks: FilePicks): Map<string, number> {
  const owners = new Map<string, number>();
  for (const [id, names] of Object.entries(picks)) for (const n of names) owners.set(n, Number(id));
  return owners;
}

/** Tick / untick a file for an account. A file another account has, or an 11th file, changes nothing. */
export function togglePick(picks: FilePicks, id: number, name: string): FilePicks {
  const mine = picks[id] ?? [];
  if (mine.includes(name)) return { ...picks, [id]: mine.filter((n) => n !== name) };
  if (mine.length >= MAX_FILES_PER_ACCOUNT || fileOwners(picks).has(name)) return picks;
  return { ...picks, [id]: [...mine, name] };
}

/** Give every account that has fewer than `perAccount` files the next free ones, in list order. */
export function autoFill(picks: FilePicks, ids: number[], files: FolderFile[], perAccount: number): FilePicks {
  const taken = fileOwners(picks);
  const free = files.map((f) => f.name).filter((n) => !taken.has(n));
  const next: FilePicks = { ...picks };
  for (const id of ids) {
    const mine = [...(next[id] ?? [])];
    while (mine.length < perAccount && free.length) mine.push(free.shift()!);
    next[id] = mine;
  }
  return next;
}

/** Split accounts into requests: at most 20 accounts, and small enough for the request header the
 *  body travels in (an accented letter takes 6 characters there). */
export function chunkByFiles(ids: number[], picks: FilePicks, limit = 12000): number[][] {
  const chunks: number[][] = []; let size = 0;
  for (const id of ids) {
    const n = JSON.stringify(picks[id] ?? []).replace(/[\u007f-\uffff]/g, "......").length + 24;
    if (!chunks.length || chunks[chunks.length - 1].length >= 20 || size + n > limit) { chunks.push([]); size = 0; }
    chunks[chunks.length - 1].push(id); size += n;
  }
  return chunks;
}
