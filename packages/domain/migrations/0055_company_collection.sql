-- #909: seed existing workspaces without changing a Company they already own, even when restricted.
INSERT INTO "collection" ("id", "workspace_id", "name", "description", "audience", "created_by", "created_at", "status")
SELECT uuidv7(), owners."workspace_id", 'Company', '', 'open', owners."user_id", now(), 'active'
FROM (
  SELECT DISTINCT ON ("workspace_id") "workspace_id", "user_id"
  FROM "workspace_member"
  WHERE "role" = 'owner' AND "status" = 'active'
  ORDER BY "workspace_id", "created_at", "id"
) AS owners
ON CONFLICT ("workspace_id", lower("name")) WHERE "status" = 'active' DO NOTHING;
