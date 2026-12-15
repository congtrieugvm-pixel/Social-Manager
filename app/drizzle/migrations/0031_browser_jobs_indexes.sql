-- Every few seconds each Windows machine syncs and the server expires old jobs of that user; without
-- these the whole browser_jobs table was read each time (D1 Free: 5M rows read a day — exceeded 2026-12-15).
CREATE INDEX IF NOT EXISTS browser_jobs_owner_pending ON browser_jobs(owner_user_id, state, expires_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS browser_jobs_owner_created ON browser_jobs(owner_user_id, created_at);
