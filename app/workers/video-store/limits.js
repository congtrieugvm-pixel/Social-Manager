// Shared by the video Worker and the main app (src/lib/video-store.ts).
export const PART_BYTES = 32 * 1024 * 1024; // one request (Cloudflare refuses bodies over 100 MB)
export const MAX_VIDEO_BYTES = 2 * 1024 ** 3; // what Meta's Video API error codes give as its largest video
export const MAX_TOTAL_BYTES = 9.5e9; // all videos in R2 together: stays inside the free 10 GB
export const VIDEO_TTL = 48 * 3600;
export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{43}$/;
