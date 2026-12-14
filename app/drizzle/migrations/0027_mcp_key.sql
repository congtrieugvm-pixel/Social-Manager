-- MCP (Claude) API key: sha256 hex of the user's key, separate from the extension key (it controls everything).
ALTER TABLE app_users ADD COLUMN mcp_key_hash TEXT;
