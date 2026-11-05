DROP INDEX "agent_workspace_id_name_active_key";--> statement-breakpoint
ALTER TABLE "agent" ADD COLUMN "origin" text DEFAULT 'workspace';--> statement-breakpoint
CREATE UNIQUE INDEX "agent_workspace_id_agora_key" ON "agent" USING btree ("workspace_id") WHERE "agent"."origin" = 'agora';--> statement-breakpoint
CREATE UNIQUE INDEX "agent_workspace_id_name_active_key" ON "agent" USING btree ("workspace_id",lower("name")) WHERE "agent"."status" = 'active' and "agent"."origin" = 'workspace';--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_origin_check" CHECK ("agent"."origin" in ('workspace', 'agora'));