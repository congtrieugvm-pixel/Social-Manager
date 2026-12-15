-- "Kiểm tra Creator Rewards": what TikTok Studio → Monetization showed for the account last time.
ALTER TABLE accounts ADD COLUMN rewards_status TEXT;       -- joined | eligible | ineligible | unavailable | restricted (NULL = never checked)
ALTER TABLE accounts ADD COLUMN rewards_detail TEXT;       -- JSON {met,total,button,income7,income30}
ALTER TABLE accounts ADD COLUMN rewards_checked_at INTEGER; -- epoch s
