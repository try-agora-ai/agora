-- #1309: every agent whose current version runs by the API key on a model retired in #1225 (GPT-5, GPT-5 mini,
-- GPT-4.1, GPT-5.6 Luna) moves to GPT-6 Luna by the API key, in a new version Agora saves itself
-- (`system_change = 'model_retired'`, no person). Nothing written before changes: old versions, their Tools, Skills and
-- Collections and the Runs that used them stay as they were. GPT-5.6 Luna by the subscription stays: the Codex plan still
-- offers it. A version from before #1292 (no `model_access`) runs by the subscription while the workspace has one that
-- has not ended, so it stays too. Idempotent: once moved, no current version is on a retired model by the API key.
-- One NOTICE per workspace with the count of agents moved, ids only (the migrations command logs them).
DO $$
DECLARE
  moved record;
BEGIN
  CREATE TEMPORARY TABLE "retired_model_move" ON COMMIT DROP AS
  SELECT
    a."workspace_id",
    a."id" AS "agent_id",
    v."id" AS "from_version_id",
    (SELECT max(n."number") + 1 FROM "agent_version" n WHERE n."agent_id" = a."id") AS "number",
    -- ADR-0013: replace the first 48 bits with Unix milliseconds and set version 7; keep the random UUID's variant.
    overlay(
      overlay(replace(gen_random_uuid()::text, '-', '')
        PLACING lpad(to_hex(floor(extract(epoch FROM now()) * 1000)::bigint), 12, '0') FROM 1 FOR 12)
      PLACING '7' FROM 13 FOR 1
    )::uuid AS "to_version_id"
  FROM "agent" a
  JOIN "agent_version" v ON v."agent_id" = a."id" AND v."id" = a."current_version_id"
  WHERE v."model" IN ('gpt-5', 'gpt-5-mini', 'gpt-4.1')
    OR (
      v."model" = 'gpt-5.6-luna'
      AND (
        v."model_access" = 'api'
        OR (
          v."model_access" IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM "model_subscription" s WHERE s."workspace_id" = a."workspace_id" AND s."status" <> 'ended'
          )
        )
      )
    );

  INSERT INTO "agent_version" (
    "id", "workspace_id", "agent_id", "number", "name", "description", "instructions", "model", "model_access",
    "reasoning_level", "created_by", "system_change", "created_at"
  )
  SELECT
    m."to_version_id", v."workspace_id", v."agent_id", m."number", v."name", v."description", v."instructions",
    'gpt-6-luna', 'api', v."reasoning_level", NULL, 'model_retired', now()
  FROM "retired_model_move" m
  JOIN "agent_version" v ON v."id" = m."from_version_id";

  -- The new version keeps every Tool, Skill and Collection of the one it follows, a retired Tool included: only the
  -- model changes.
  INSERT INTO "agent_version_tool" ("id", "workspace_id", "agent_id", "agent_version_id", "tool_id", "created_at")
  SELECT
    overlay(
      overlay(replace(gen_random_uuid()::text, '-', '')
        PLACING lpad(to_hex(floor(extract(epoch FROM now()) * 1000)::bigint), 12, '0') FROM 1 FOR 12)
      PLACING '7' FROM 13 FOR 1
    )::uuid, t."workspace_id", t."agent_id", m."to_version_id", t."tool_id", now()
  FROM "retired_model_move" m
  JOIN "agent_version_tool" t ON t."agent_version_id" = m."from_version_id";

  INSERT INTO "agent_version_skill" ("id", "workspace_id", "agent_id", "agent_version_id", "skill_id", "created_at")
  SELECT
    overlay(
      overlay(replace(gen_random_uuid()::text, '-', '')
        PLACING lpad(to_hex(floor(extract(epoch FROM now()) * 1000)::bigint), 12, '0') FROM 1 FOR 12)
      PLACING '7' FROM 13 FOR 1
    )::uuid, s."workspace_id", s."agent_id", m."to_version_id", s."skill_id", now()
  FROM "retired_model_move" m
  JOIN "agent_version_skill" s ON s."agent_version_id" = m."from_version_id";

  INSERT INTO "agent_version_collection" (
    "id", "workspace_id", "agent_id", "agent_version_id", "collection_id", "created_at"
  )
  SELECT
    overlay(
      overlay(replace(gen_random_uuid()::text, '-', '')
        PLACING lpad(to_hex(floor(extract(epoch FROM now()) * 1000)::bigint), 12, '0') FROM 1 FOR 12)
      PLACING '7' FROM 13 FOR 1
    )::uuid, c."workspace_id", c."agent_id", m."to_version_id", c."collection_id", now()
  FROM "retired_model_move" m
  JOIN "agent_version_collection" c ON c."agent_version_id" = m."from_version_id";

  UPDATE "agent" a
  SET "current_version_id" = m."to_version_id"
  FROM "retired_model_move" m
  WHERE a."id" = m."agent_id";

  -- Manage → Models: a default on a retired model goes back to Automatic.
  UPDATE "model_setting"
  SET "default_model" = NULL
  WHERE "default_model" IN ('gpt-5', 'gpt-5-mini', 'gpt-4.1', 'gpt-5.6-luna');

  FOR moved IN
    SELECT m."workspace_id", count(*) AS "agents" FROM "retired_model_move" m GROUP BY m."workspace_id"
    ORDER BY m."workspace_id"
  LOOP
    RAISE NOTICE 'agents moved off retired models: workspace=workspace_% agents=%', moved."workspace_id", moved."agents";
  END LOOP;
END
$$;
