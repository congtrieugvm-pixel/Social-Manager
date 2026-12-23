-- Videos uploaded for "Đăng bài" (MCP tool create_video_upload_link). Only the list lives here; the
-- bytes are in the social-manager-video Worker (one Durable Object per video), public at
-- /api/video/<id>.mp4 for 48 h. status: 'uploading' (space reserved) → 'ready'.
CREATE TABLE IF NOT EXISTS media_videos (
  id TEXT PRIMARY KEY,                -- sha-256, base64url: the public URL's secret
  owner_user_id INTEGER NOT NULL,
  name TEXT,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_videos_owner ON media_videos(owner_user_id, created_at);
CREATE INDEX IF NOT EXISTS media_videos_expires ON media_videos(expires_at);
