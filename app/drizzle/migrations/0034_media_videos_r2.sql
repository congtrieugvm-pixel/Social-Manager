-- Uploaded videos move to R2 (bucket social-manager-videos), one multipart upload per video.
-- upload_id NULL = an older video still in its Durable Object (gone 48 h after this migration).
ALTER TABLE media_videos ADD COLUMN upload_id TEXT;
-- The parts R2 already has; deleted once the video is complete.
CREATE TABLE IF NOT EXISTS media_video_parts (
  video_id TEXT NOT NULL,
  part INTEGER NOT NULL,
  etag TEXT NOT NULL,
  PRIMARY KEY (video_id, part)
) WITHOUT ROWID;
