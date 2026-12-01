-- Proxy groups: proxies sharing a group name can be split evenly across selected accounts.
ALTER TABLE browser_proxies ADD COLUMN group_name TEXT;
