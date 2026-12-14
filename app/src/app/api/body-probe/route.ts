import { NextResponse } from "next/server";

// TEMPORARY probe: can a route handler read a real POST body on Cloudflare Workers today?
// (req-body.ts says every body method threw under opennext's unenv polyfill.) Removed after the test.
export async function POST(req: Request) {
  const out: Record<string, unknown> = {};
  try { const text = await req.text(); out.text = { ok: true, length: text.length, head: text.slice(0, 40) }; }
  catch (e) { out.text = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
}
