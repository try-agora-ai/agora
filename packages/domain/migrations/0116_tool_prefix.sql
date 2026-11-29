-- #1401 (ADR-0166): drizzle-kit generated the column NOT NULL at once; it is added nullable, filled, then made NOT NULL.
ALTER TABLE "tool" ADD COLUMN "prefix" text;--> statement-breakpoint
ALTER TABLE "tool" ADD CONSTRAINT "tool_workspace_id_prefix_key" UNIQUE("workspace_id","prefix");--> statement-breakpoint
-- The prefix suggested as `suggestToolPrefix` does (tool-prefix.ts): the catalog's id of the server, or the name, then
-- the organisation of the account. Accents become `_` here, unlike the code: a derived prefix, never compared to it.
CREATE FUNCTION "tool_prefix_suggestion"(tool_name text, server_url text, account_name text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
	name_slug text := btrim(regexp_replace(lower(tool_name), '[^a-z0-9]+', '_', 'g'), '_');
	service text;
	account text := coalesce(account_name, '');
BEGIN
	service := CASE rtrim(lower(server_url), '/')
		WHEN 'https://mcp.linear.app/mcp' THEN 'linear'
		WHEN 'https://api.githubcopilot.com/mcp' THEN 'github'
		WHEN 'https://mcp.notion.com/mcp' THEN 'notion'
		WHEN 'https://mcp.atlassian.com/v2/mcp' THEN 'atlassian'
		WHEN 'https://mcp.asana.com/v2/mcp' THEN 'asana'
		WHEN 'https://gitlab.com/api/v4/mcp' THEN 'gitlab'
		WHEN 'https://mcp.intercom.com/mcp' THEN 'intercom'
		WHEN 'https://mcp.supabase.com/mcp' THEN 'supabase'
		ELSE name_slug
	END;
	service := coalesce(nullif(rtrim(left(service, 12), '_'), ''), 'tool');
	IF account ~ '^[^@\s]+@[^@.\s]+\.[^@\s]+$' THEN
		account := CASE
			WHEN lower(split_part(split_part(account, '@', 2), '.', 1)) IN
				('gmail', 'googlemail', 'outlook', 'hotmail', 'live', 'yahoo', 'icloud', 'proton', 'protonmail')
			THEN split_part(account, '@', 1)
			ELSE split_part(split_part(account, '@', 2), '.', 1)
		END;
	END IF;
	account := btrim(regexp_replace(lower(account), '[^a-z0-9]+', '_', 'g'), '_');
	IF account = '' OR account = service OR account = name_slug THEN
		RETURN service;
	END IF;
	RETURN rtrim(left(service || '_' || account, 24), '_');
END $$;--> statement-breakpoint
-- `wanted`, or `wanted_2`, `wanted_3`… cut to fit, the first no Tool of the workspace has, a retired one included.
CREATE FUNCTION "tool_prefix_free"(workspace uuid, wanted text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
	candidate text := wanted;
	n int := 1;
BEGIN
	WHILE EXISTS (SELECT 1 FROM "tool" WHERE "workspace_id" = workspace AND "prefix" = candidate) LOOP
		n := n + 1;
		candidate := rtrim(left(wanted, 24 - length('_' || n)), '_') || '_' || n;
	END LOOP;
	RETURN candidate;
END $$;--> statement-breakpoint
-- A Tool an API from before #1401 creates during the deploy comes without a prefix: it gets the suggestion, so no row
-- is ever without one and the prefix is reserved like any other. That API holds the workspace row too (ADR-0026).
CREATE FUNCTION "tool_prefix_filled"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	NEW."prefix" := "tool_prefix_free"(NEW."workspace_id", "tool_prefix_suggestion"(NEW."name", NEW."server_url", (
		SELECT "account_name" FROM "connection"
		WHERE "connection"."workspace_id" = NEW."workspace_id" AND "connection"."id" = NEW."connection_id"
	)));
	RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "tool_prefix_filled" BEFORE INSERT ON "tool"
	FOR EACH ROW WHEN (NEW."prefix" IS NULL) EXECUTE FUNCTION "tool_prefix_filled"();--> statement-breakpoint
-- The Tools that exist. First, the names a transcript, a memory or a paused reply kept from before keep their Tool: the
-- unsuffixed `<name>__<operation>` of ADR-0064 was the oldest active Tool's of that name, which keeps that name as its
-- prefix when it is a valid one; then each retired Tool keeps its own the same way when it is still free, reserved, so
-- no other account takes a name it had. Then every other Tool, the oldest first, gets its suggestion, numbered.
DO $$
DECLARE
	t record;
	legacy text;
BEGIN
	FOR t IN
		SELECT "id", "workspace_id", "name" FROM "tool"
		ORDER BY "status" <> 'active', "workspace_id", "created_at", "id"
	LOOP
		legacy := coalesce(nullif(lower(btrim(regexp_replace(t."name", '[^A-Za-z0-9_-]+', '_', 'g'), '_')), ''), 'tool');
		IF legacy ~ '^[a-z0-9]+(_[a-z0-9]+)*$' AND length(legacy) <= 24 AND NOT EXISTS (
			SELECT 1 FROM "tool" WHERE "workspace_id" = t."workspace_id" AND "prefix" = legacy
		) THEN
			UPDATE "tool" SET "prefix" = legacy WHERE "id" = t."id";
		END IF;
	END LOOP;
	FOR t IN
		SELECT "tool"."id", "tool"."workspace_id", "tool"."name", "tool"."server_url", "connection"."account_name"
		FROM "tool"
		JOIN "connection" ON "connection"."workspace_id" = "tool"."workspace_id" AND "connection"."id" = "tool"."connection_id"
		WHERE "tool"."prefix" IS NULL
		ORDER BY "tool"."workspace_id", "tool"."created_at", "tool"."id"
	LOOP
		UPDATE "tool"
		SET "prefix" = "tool_prefix_free"(t."workspace_id", "tool_prefix_suggestion"(t."name", t."server_url", t."account_name"))
		WHERE "id" = t."id";
	END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "tool" ALTER COLUMN "prefix" SET NOT NULL;
