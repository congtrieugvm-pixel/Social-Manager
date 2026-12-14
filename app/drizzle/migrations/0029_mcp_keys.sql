-- MCP keys that never expire, several per user (a new key no longer kills the old one), plus
-- OAuth for the claude.ai connector "Connect" button (approve once on the website, no expiry).
CREATE TABLE IF NOT EXISTS mcp_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id INTEGER NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,        -- sha256 hex of the access key / OAuth access token
  refresh_hash TEXT UNIQUE,             -- OAuth only: sha256 hex of the refresh token
  label TEXT NOT NULL,
  client_id TEXT,                       -- OAuth client that got it (NULL = made on the website)
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS mcp_keys_owner ON mcp_keys(owner_user_id);
-- The single key of the old design keeps working.
INSERT INTO mcp_keys (owner_user_id, key_hash, label, created_at)
  SELECT id, mcp_key_hash, 'Key cũ', CAST(strftime('%s','now') AS INTEGER) FROM app_users WHERE mcp_key_hash IS NOT NULL;
UPDATE app_users SET mcp_key_hash = NULL;

CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
  client_id TEXT PRIMARY KEY,
  name TEXT,
  redirect_uris TEXT NOT NULL,          -- JSON array
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  owner_user_id INTEGER NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
