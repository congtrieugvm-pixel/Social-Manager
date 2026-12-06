-- The login / sign-up step a window is at ("Đang mở trình duyệt · Chờ mã email"): {name, detail, at}.
ALTER TABLE browser_jobs ADD COLUMN step TEXT;
