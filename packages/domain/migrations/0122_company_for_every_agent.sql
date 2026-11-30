-- #1409 (ADR-0170): every workspace has its Company, and every agent reads it, in a version of its own.
--
-- 1. A workspace without an active Company whose name "Company" is taken by another active Collection (#946: a
--    restricted one, never marked) keeps that Collection, its items, grants and Rooms, renamed "Company (restricted)":
--    nothing becomes the Company by its name; with that name taken too, "Company (restricted <its id>)". A NOTICE
--    counts them.
-- 2. A workspace without an active Company gets one, open, by its earliest active Owner, as sign-up writes it (#909). A
--    NOTICE counts the workspaces still without one, which should be none.
-- 3. Every active agent of a workspace whose current version lacks the Company gets a new version: the same as the one
--    it follows, plus the Company. Nothing written before changes: old versions, their Tools, Skills and Collections
--    and the Runs that used them stay as they were. Metis (`origin = 'agora'`) reads with the permissions of whoever
--    asks (ADR-0083), and an archived agent comes back with what it had: neither changes. The version keeps
--    `system_change` null and the author of the one it follows, as 0099 kept the author: the API still serving during
--    the pre-deploy accepts only the values it knows, and refuses a version with a new one.
-- 4. In each Room where such an agent is active, the Company comes in with it, as an edit of its knowledge brings it
--    (`bringKnowledge`): its `room_collection` row, by the author of the version, and one more permissions version
--    where the Company is new to the Room. The Company is open, so every member reads it and no agent is suspended.
--    No event is written: only `appendEvent` writes the Room's log; the Room lists the Company from its rows.
--
-- No table is altered: the locks are rows, the agents' first and in id order, as an edit takes them.
-- Idempotent: a second run finds every workspace with its Company and every current version with it.
DO $$
DECLARE
  counted record;
BEGIN
  -- An edit locks the agent's row (`lockAgentRecord`, FOR NO KEY UPDATE) before it numbers its version and before it
  -- holds its Collections' rows: taking the agents' rows first, in a fixed order, and only then touching a Collection,
  -- the order is an edit's, and the numbers below are read after any edit under way has committed.
  PERFORM 1
  FROM "agent" a
  WHERE a."status" = 'active' AND a."origin" = 'workspace'
  ORDER BY a."id"
  FOR NO KEY UPDATE OF a;

  WITH renamed AS (
    UPDATE "collection" c
    -- "Company (restricted)" taken too, the Collection's own whole id tells it apart, a name no other Collection has
    -- unless someone typed this id: no workspace is left without a Company, and the unique index never stops the file.
    SET "name" = CASE
      WHEN EXISTS (
        SELECT 1 FROM "collection" k
        WHERE k."workspace_id" = c."workspace_id" AND k."status" = 'active' AND lower(k."name") = 'company (restricted)'
      ) THEN 'Company (restricted ' || c."id"::text || ')'
      ELSE 'Company (restricted)'
    END
    WHERE c."status" = 'active' AND NOT c."is_company" AND lower(c."name") = 'company'
      AND NOT EXISTS (
        SELECT 1 FROM "collection" k WHERE k."workspace_id" = c."workspace_id" AND k."is_company" AND k."status" = 'active'
      )
    RETURNING c."id"
  )
  SELECT count(*) AS "collections" INTO counted FROM renamed;
  RAISE NOTICE 'Collections called Company renamed: %', counted."collections";

  INSERT INTO "collection" (
    "id", "workspace_id", "name", "description", "audience", "is_company", "created_by", "created_at", "status"
  )
  -- ADR-0013: replace the first 48 bits with Unix milliseconds and set version 7; keep the random UUID's variant.
  SELECT overlay(
    overlay(replace(gen_random_uuid()::text, '-', '')
      PLACING lpad(to_hex(floor(extract(epoch FROM now()) * 1000)::bigint), 12, '0') FROM 1 FOR 12)
    PLACING '7' FROM 13 FOR 1
  )::uuid, owners."workspace_id", 'Company', '', 'open', true, owners."user_id", now(), 'active'
  FROM (
    SELECT DISTINCT ON (m."workspace_id") m."workspace_id", m."user_id"
    FROM "workspace_member" m
    WHERE m."role" = 'owner' AND m."status" = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM "collection" c WHERE c."workspace_id" = m."workspace_id" AND c."is_company" AND c."status" = 'active'
      )
    ORDER BY m."workspace_id", m."created_at", m."id"
  ) AS owners
  ON CONFLICT ("workspace_id", lower("name")) WHERE "status" = 'active' DO NOTHING;

  FOR counted IN
    SELECT count(*) AS "workspaces" FROM "workspace" w
    WHERE NOT EXISTS (
      SELECT 1 FROM "collection" c WHERE c."workspace_id" = w."id" AND c."is_company" AND c."status" = 'active'
    )
  LOOP
    RAISE NOTICE 'workspaces without a Company: %', counted."workspaces";
  END LOOP;

  CREATE TEMPORARY TABLE "company_move" ON COMMIT DROP AS
  SELECT
    a."workspace_id",
    a."id" AS "agent_id",
    v."id" AS "from_version_id",
    v."created_by",
    c."id" AS "company_id",
    (SELECT max(n."number") + 1 FROM "agent_version" n WHERE n."agent_id" = a."id") AS "number",
    overlay(
      overlay(replace(gen_random_uuid()::text, '-', '')
        PLACING lpad(to_hex(floor(extract(epoch FROM now()) * 1000)::bigint), 12, '0') FROM 1 FOR 12)
      PLACING '7' FROM 13 FOR 1
    )::uuid AS "to_version_id"
  FROM "agent" a
  JOIN "agent_version" v ON v."agent_id" = a."id" AND v."id" = a."current_version_id"
  JOIN "collection" c ON c."workspace_id" = a."workspace_id" AND c."is_company" AND c."status" = 'active'
  WHERE a."status" = 'active' AND a."origin" = 'workspace'
    AND NOT EXISTS (
      SELECT 1 FROM "agent_version_collection" k WHERE k."agent_version_id" = v."id" AND k."collection_id" = c."id"
    );

  INSERT INTO "agent_version" (
    "id", "workspace_id", "agent_id", "number", "name", "description", "instructions", "model", "model_access",
    "reasoning_level", "created_by", "created_at"
  )
  SELECT
    m."to_version_id", v."workspace_id", v."agent_id", m."number", v."name", v."description", v."instructions",
    v."model", v."model_access", v."reasoning_level", v."created_by", now()
  FROM "company_move" m
  JOIN "agent_version" v ON v."id" = m."from_version_id";

  -- The new version keeps every Tool, Skill and Collection of the one it follows, a retired Tool included.
  INSERT INTO "agent_version_tool" ("id", "workspace_id", "agent_id", "agent_version_id", "tool_id", "created_at")
  SELECT
    overlay(
      overlay(replace(gen_random_uuid()::text, '-', '')
        PLACING lpad(to_hex(floor(extract(epoch FROM now()) * 1000)::bigint), 12, '0') FROM 1 FOR 12)
      PLACING '7' FROM 13 FOR 1
    )::uuid, t."workspace_id", t."agent_id", m."to_version_id", t."tool_id", now()
  FROM "company_move" m
  JOIN "agent_version_tool" t ON t."agent_version_id" = m."from_version_id";

  INSERT INTO "agent_version_skill" ("id", "workspace_id", "agent_id", "agent_version_id", "skill_id", "created_at")
  SELECT
    overlay(
      overlay(replace(gen_random_uuid()::text, '-', '')
        PLACING lpad(to_hex(floor(extract(epoch FROM now()) * 1000)::bigint), 12, '0') FROM 1 FOR 12)
      PLACING '7' FROM 13 FOR 1
    )::uuid, s."workspace_id", s."agent_id", m."to_version_id", s."skill_id", now()
  FROM "company_move" m
  JOIN "agent_version_skill" s ON s."agent_version_id" = m."from_version_id";

  INSERT INTO "agent_version_collection" (
    "id", "workspace_id", "agent_id", "agent_version_id", "collection_id", "created_at"
  )
  SELECT
    overlay(
      overlay(replace(gen_random_uuid()::text, '-', '')
        PLACING lpad(to_hex(floor(extract(epoch FROM now()) * 1000)::bigint), 12, '0') FROM 1 FOR 12)
      PLACING '7' FROM 13 FOR 1
    )::uuid, kept."workspace_id", kept."agent_id", kept."to_version_id", kept."collection_id", now()
  FROM (
    SELECT c."workspace_id", c."agent_id", m."to_version_id", c."collection_id"
    FROM "company_move" m
    JOIN "agent_version_collection" c ON c."agent_version_id" = m."from_version_id"
    UNION ALL
    SELECT m."workspace_id", m."agent_id", m."to_version_id", m."company_id" FROM "company_move" m
  ) AS kept;

  UPDATE "agent" a
  SET "current_version_id" = m."to_version_id"
  FROM "company_move" m
  WHERE a."id" = m."agent_id";

  -- The Rooms where the Company is new, before its rows come in: one more permissions version for each.
  UPDATE "room" r
  SET "permissions_version" = r."permissions_version" + 1
  WHERE r."id" IN (
    SELECT ra."room_id"
    FROM "company_move" m
    JOIN "room_agent" ra ON ra."agent_id" = m."agent_id" AND ra."status" = 'active'
    WHERE NOT EXISTS (
      SELECT 1 FROM "room_collection" rc
      WHERE rc."room_id" = ra."room_id" AND rc."collection_id" = m."company_id" AND rc."status" = 'active'
    )
  );

  INSERT INTO "room_collection" (
    "id", "workspace_id", "room_id", "collection_id", "linked_by", "agent_id", "created_at", "status"
  )
  SELECT
    overlay(
      overlay(replace(gen_random_uuid()::text, '-', '')
        PLACING lpad(to_hex(floor(extract(epoch FROM now()) * 1000)::bigint), 12, '0') FROM 1 FOR 12)
      PLACING '7' FROM 13 FOR 1
    )::uuid, m."workspace_id", ra."room_id", m."company_id", m."created_by", m."agent_id", now(), 'active'
  FROM "company_move" m
  JOIN "room_agent" ra ON ra."agent_id" = m."agent_id" AND ra."status" = 'active'
  ON CONFLICT DO NOTHING;

  FOR counted IN
    SELECT m."workspace_id", count(*) AS "agents" FROM "company_move" m GROUP BY m."workspace_id"
    ORDER BY m."workspace_id"
  LOOP
    RAISE NOTICE 'agents given the Company: workspace=workspace_% agents=%', counted."workspace_id", counted."agents";
  END LOOP;
END
$$;
