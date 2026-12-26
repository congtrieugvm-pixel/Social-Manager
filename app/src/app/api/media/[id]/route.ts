import { openImage } from "@/lib/media-store";
import { tagAiImage } from "@/lib/ai-image-tag";

// Public: an uploaded image, for Facebook to fetch when a post uses it. The id is 32 random bytes
// (the link is the secret); it stops working after 48 hours. Served as an image only — never as a
// page (nosniff + an empty CSP), and only files that really are JPEG / PNG / GIF / WebP were kept.
// ?ai=1: the same picture carrying the standard "made with AI" tag (posts with the AI label).
async function serve(req: Request, ctx: { params: Promise<{ id: string }> }, head: boolean) {
  const { id } = await ctx.params;
  const img = await openImage(id);
  if (!img) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const bytes = new URL(req.url).searchParams.get("ai") === "1" ? tagAiImage(img.bytes, img.mime) : img.bytes;
  return new Response(head ? null : (bytes as BodyInit), {
    headers: {
      "Content-Type": img.mime,
      "Content-Length": String(bytes.length),
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
      "Content-Disposition": "inline",
    },
  });
}

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) { return serve(req, ctx, false); }
export async function HEAD(req: Request, ctx: { params: Promise<{ id: string }> }) { return serve(req, ctx, true); }
