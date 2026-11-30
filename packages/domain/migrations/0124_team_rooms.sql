ALTER TABLE "agent" ADD COLUMN "template_agent" text;--> statement-breakpoint
ALTER TABLE "room" ADD COLUMN "team_template" text;--> statement-breakpoint
ALTER TABLE "room" ADD COLUMN "lead_agent_id" uuid;--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_lead_agent_fk" FOREIGN KEY ("workspace_id","lead_agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_workspace_id_template_agent_active_key" ON "agent" USING btree ("workspace_id","template_agent") WHERE "agent"."template_agent" is not null and "agent"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "room_workspace_id_team_template_active_key" ON "room" USING btree ("workspace_id","team_template") WHERE "room"."team_template" is not null and "room"."archived_at" is null;--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_team_kind_check" CHECK ("room"."team_template" is null or "room"."kind" = 'room');--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_lead_team_check" CHECK ("room"."lead_agent_id" is null or "room"."team_template" is not null);