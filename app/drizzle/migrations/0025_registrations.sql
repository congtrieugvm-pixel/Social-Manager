-- "Đăng ký tài khoản": one row per mailbox being registered (the account row exists from the start,
-- named after the email until TikTok shows the real @handle). email = masked, for display only.
CREATE TABLE IF NOT EXISTS browser_registrations (
  account_id INTEGER PRIMARY KEY,
  owner_user_id INTEGER NOT NULL,
  email TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  handle TEXT,
  created_at INTEGER NOT NULL,
  done_at INTEGER
);
CREATE INDEX IF NOT EXISTS browser_registrations_owner ON browser_registrations(owner_user_id, created_at);