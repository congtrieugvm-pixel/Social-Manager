-- Uploaded images for "Đăng bài" (R2 is not enabled): kept 48 h in D1, served at a public,
-- unguessable URL (/api/media/<id>) so Facebook can fetch them like any image link.
CREATE TABLE IF NOT EXISTS media_files (
  id TEXT PRIMARY KEY,                -- 32 random bytes, base64url: the public URL's secret
  owner_user_id INTEGER NOT NULL,
  name TEXT,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  chunks INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_files_owner ON media_files(owner_user_id, created_at);
CREATE INDEX IF NOT EXISTS media_files_expires ON media_files(expires_at);
-- The bytes, base64, in pieces under D1's 2 MB row limit.
CREATE TABLE IF NOT EXISTS media_chunks (
  file_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (file_id, seq)
);
-- "Tải ảnh lên" links (for Claude / a phone): upload without signing in, for a short time.
CREATE TABLE IF NOT EXISTS media_upload_links (
  token_hash TEXT PRIMARY KEY,
  owner_user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
