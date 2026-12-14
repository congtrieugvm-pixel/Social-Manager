import { NextResponse } from "next/server";
import { getOwnerId } from "@/lib/scope";
import { AuthError } from "@/lib/auth";
import { MAX_IMAGE_BYTES, deleteImage, listImages, ownerOfUploadLink, saveImage } from "@/lib/media-store";

// Images for "Đăng bài" (kept 48 h, public unguessable URL — see lib/media-store.ts).
//   GET                       → { images: [...] }  this user's images
//   POST  (raw image bytes)   → { image }          signed in, or with ?t=<"Tải ảnh lên" link token>
//         header X-File-Name: the file name (URI-encoded), optional
//   DELETE ?id=<id>           → { ok }
const noStore = { "Cache-Control": "no-store" };
const fail = (e: unknown) => e instanceof AuthError
  ? NextResponse.json({ error: e.message }, { status: e.status, headers: noStore })
  : NextResponse.json({ error: "Không xử lý được ảnh. Hãy thử lại." }, { status: 500, headers: noStore });

export async function GET(req: Request) {
  try {
    const owner = await getOwnerId();
    return NextResponse.json({ images: await listImages(owner, new URL(req.url).origin) }, { headers: noStore });
  } catch (e) { return fail(e); }
}

export async function POST(req: Request) {
  try {
    const url = new URL(req.url);
    const token = url.searchParams.get("t");
    const owner = token ? await ownerOfUploadLink(token) : await getOwnerId();
    const declared = Number(req.headers.get("content-length") ?? 0);
    if (declared > MAX_IMAGE_BYTES) throw new AuthError(`Ảnh quá lớn (tối đa ${MAX_IMAGE_BYTES / 1024 / 1024} MB)`, 413);
    const bytes = new Uint8Array(await req.arrayBuffer());
    let name: string | null = null;
    try { name = decodeURIComponent(req.headers.get("x-file-name") ?? ""); } catch { name = null; }
    const image = await saveImage(owner, bytes, name, url.origin);
    return NextResponse.json({ image }, { headers: noStore });
  } catch (e) { return fail(e); }
}

export async function DELETE(req: Request) {
  try {
    const owner = await getOwnerId();
    return NextResponse.json(await deleteImage(owner, new URL(req.url).searchParams.get("id") ?? ""), { headers: noStore });
  } catch (e) { return fail(e); }
}
