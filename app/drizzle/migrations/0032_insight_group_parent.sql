-- Child groups inside a page group (two levels). NULL = top-level group.
-- No foreign key: deleting a parent promotes its children in the API, which can
-- report a name clash; ON DELETE SET NULL would break on the unique index.
ALTER TABLE insight_page_groups ADD COLUMN parent_id INTEGER;

-- Names are unique within the same parent, so two parents can both have "US".
DROP INDEX IF EXISTS insight_page_groups_owner_name;
CREATE UNIQUE INDEX IF NOT EXISTS insight_page_groups_owner_parent_name
  ON insight_page_groups(owner_user_id, COALESCE(parent_id, 0), name);
