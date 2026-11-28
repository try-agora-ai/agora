ALTER TABLE "tool" ADD COLUMN "prefix" text;--> statement-breakpoint
CREATE UNIQUE INDEX "tool_workspace_id_prefix_active_key" ON "tool" USING btree ("workspace_id","prefix") WHERE "tool"."status" = 'active';--> statement-breakpoint
-- #1401 (ADR-0166): each Tool that exists gets a prefix derived as `suggestToolPrefix` does (tool-prefix.ts), with the
-- catalog's id of its server or its name, then the organisation of its account, numbered _2, _3… among the active
-- Tools of its workspace, the oldest first. Accents become `_` here, unlike the code: a derived prefix, never compared.
DO $$
DECLARE
	t record;
	service text;
	account text;
	base text;
	candidate text;
	n int;
BEGIN
	FOR t IN
		SELECT tool.id, tool.workspace_id, tool.name, tool.server_url, tool.status, connection.account_name
		FROM tool
		JOIN connection ON connection.workspace_id = tool.workspace_id AND connection.id = tool.connection_id
		ORDER BY tool.workspace_id, tool.created_at, tool.id
	LOOP
		service := CASE rtrim(lower(t.server_url), '/')
			WHEN 'https://mcp.linear.app/mcp' THEN 'linear'
			WHEN 'https://api.githubcopilot.com/mcp' THEN 'github'
			WHEN 'https://mcp.notion.com/mcp' THEN 'notion'
			WHEN 'https://mcp.atlassian.com/v2/mcp' THEN 'atlassian'
			WHEN 'https://mcp.asana.com/v2/mcp' THEN 'asana'
			WHEN 'https://gitlab.com/api/v4/mcp' THEN 'gitlab'
			WHEN 'https://mcp.intercom.com/mcp' THEN 'intercom'
			WHEN 'https://mcp.supabase.com/mcp' THEN 'supabase'
			ELSE btrim(regexp_replace(lower(t.name), '[^a-z0-9]+', '_', 'g'), '_')
		END;
		service := coalesce(nullif(rtrim(left(service, 12), '_'), ''), 'tool');
		account := coalesce(t.account_name, '');
		IF account ~ '^[^@\s]+@[^@.\s]+\.[^@\s]+$' THEN
			account := CASE
				WHEN lower(split_part(split_part(account, '@', 2), '.', 1)) IN
					('gmail', 'googlemail', 'outlook', 'hotmail', 'live', 'yahoo', 'icloud', 'proton', 'protonmail')
				THEN split_part(account, '@', 1)
				ELSE split_part(split_part(account, '@', 2), '.', 1)
			END;
		END IF;
		account := btrim(regexp_replace(lower(account), '[^a-z0-9]+', '_', 'g'), '_');
		base := CASE
			WHEN account = '' OR account = service OR account = btrim(regexp_replace(lower(t.name), '[^a-z0-9]+', '_', 'g'), '_')
			THEN service
			ELSE rtrim(left(service || '_' || account, 24), '_')
		END;
		candidate := base;
		n := 1;
		WHILE t.status = 'active' AND EXISTS (
			SELECT 1 FROM tool other
			WHERE other.workspace_id = t.workspace_id AND other.status = 'active' AND other.prefix = candidate
		) LOOP
			n := n + 1;
			candidate := rtrim(left(base, 24 - length('_' || n)), '_') || '_' || n;
		END LOOP;
		UPDATE tool SET prefix = candidate WHERE id = t.id;
	END LOOP;
END $$;
