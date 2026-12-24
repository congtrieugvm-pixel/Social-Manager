import { NextResponse } from "next/server";
import { getOwnerId } from "@/lib/scope";
import { AuthError } from "@/lib/auth";
import { createBrowserUpload, deleteVideo, listVideos } from "@/lib/video-store";

// Videos uploaded for "Đăng bài" (kept 48 h — see lib/video-store.ts). Uploads go to /api/video.
//   GET             → { videos: [...] }  this user's videos
//   POST            → { id, uploadUrl, partBytes, maxBytes }  for one upload from the browser
//   DELETE ?id=<id> → { ok }             frees its space now; the public link stops working
const noStore = { "Cache-Control": "no-store" };
const fail = (e: unknown) => e instanceof AuthError
  ? NextResponse.json({ error: e.message }, { status: e.status, headers: noStore })
  : NextResponse.json({ error: "Không xử lý được video. Hãy thử lại." }, { status: 500, headers: noStore });

export async function GET(req: Request) {
  try {
    const owner = await getOwnerId();
    return NextResponse.json({ videos: await listVideos(owner, new URL(req.url).origin, 50) }, { headers: noStore });
  } catch (e) { return fail(e); }
}

export async function POST(req: Request) {
  try {
    const owner = await getOwnerId();
    return NextResponse.json(await createBrowserUpload(owner, new URL(req.url).origin), { headers: noStore });
  } catch (e) { return fail(e); }
}

export async function DELETE(req: Request) {
  try {
    const owner = await getOwnerId();
    return NextResponse.json(await deleteVideo(owner, new URL(req.url).searchParams.get("id") ?? ""), { headers: noStore });
  } catch (e) { return fail(e); }
}
