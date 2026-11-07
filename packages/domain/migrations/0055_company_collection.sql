-- #909: seed existing workspaces without changing a Company they already own, even when restricted.
INSERT INTO "collection" ("id", "workspace_id", "name", "description", "audience", "created_by", "created_at", "status")
-- ADR-0013: replace the first 48 bits with Unix milliseconds and set version 7; keep the random UUID's variant.
SELECT overlay(
  overlay(replace(gen_random_uuid()::text, '-', '')
    PLACING lpad(to_hex(floor(extract(epoch FROM now()) * 1000)::bigint), 12, '0') FROM 1 FOR 12)
  PLACING '7' FROM 13 FOR 1
)::uuid, owners."workspace_id", 'Company', '', 'open', owners."user_id", now(), 'active'
FROM (
  SELECT DISTINCT ON ("workspace_id") "workspace_id", "user_id"
  FROM "workspace_member"
  WHERE "role" = 'owner' AND "status" = 'active'
  ORDER BY "workspace_id", "created_at", "id"
) AS owners
ON CONFLICT ("workspace_id", lower("name")) WHERE "status" = 'active' DO NOTHING;
