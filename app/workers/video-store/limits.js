// Shared by the video Worker and the main app (src/lib/video-store.ts).
export const PART_BYTES = 32 * 1024 * 1024; // one request (Cloudflare refuses bodies over 100 MB)
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024; // a Durable Object holds 1 GB on the Free plan
export const MAX_TOTAL_BYTES = 4.5e9; // all live videos together; the account's Free limit is 5 GB
export const VIDEO_TTL = 48 * 3600;
export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{43}$/;
