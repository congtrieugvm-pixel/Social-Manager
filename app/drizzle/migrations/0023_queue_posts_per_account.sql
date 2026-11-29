-- Posting again while an account is posting now queues behind it (same window), so an account may
-- have several active post jobs. Their order is kept by sync (one piece of work per account at a time).
DROP INDEX IF EXISTS browser_jobs_active_post;
