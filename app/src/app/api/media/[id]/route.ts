import { openImage } from "@/lib/media-store";

// Public: an uploaded image, for Facebook to fetch when a post uses it. The id is 32 random bytes
// (the link is the secret); it stops working after 48 hours. Served as an image only — never as a
// page (nosniff + an empty CSP), and only files that really are JPEG / PNG / GIF / WebP were kept.
async function serve(ctx: { params: Promise<{ id: string }> }, head: boolean) {
  const { id } = await ctx.params;
  const img = await openImage(id);
  if (!img) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(head ? null : (img.bytes as BodyInit), {
    headers: {
      "Content-Type": img.mime,
      "Content-Length": String(img.size),
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
      "Content-Disposition": "inline",
    },
  });
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) { return serve(ctx, false); }
export async function HEAD(_req: Request, ctx: { params: Promise<{ id: string }> }) { return serve(ctx, true); }
