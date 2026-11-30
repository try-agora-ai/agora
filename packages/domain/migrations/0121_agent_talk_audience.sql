CREATE TABLE "agent_talker" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"user_id" uuid,
	"group_id" uuid,
	"chosen_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "agent_talker_subject_check" CHECK (("agent_talker"."user_id" is null) <> ("agent_talker"."group_id" is null)),
	CONSTRAINT "agent_talker_status_check" CHECK ("agent_talker"."status" in ('active', 'removed')),
	CONSTRAINT "agent_talker_removed_at_check" CHECK (("agent_talker"."status" = 'removed') = ("agent_talker"."removed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "agent" ADD COLUMN "talk_audience" text DEFAULT 'workspace' NOT NULL;--> statement-breakpoint
ALTER TABLE "room" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_talker" ADD CONSTRAINT "agent_talker_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_talker" ADD CONSTRAINT "agent_talker_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_talker" ADD CONSTRAINT "agent_talker_group_fk" FOREIGN KEY ("workspace_id","group_id") REFERENCES "public"."workspace_group"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_talker" ADD CONSTRAINT "agent_talker_chosen_by_fk" FOREIGN KEY ("workspace_id","chosen_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_talker_agent_id_user_id_active_key" ON "agent_talker" USING btree ("agent_id","user_id") WHERE "agent_talker"."status" = 'active' and "agent_talker"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_talker_agent_id_group_id_active_key" ON "agent_talker" USING btree ("agent_id","group_id") WHERE "agent_talker"."status" = 'active' and "agent_talker"."group_id" is not null;--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_agent_id_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_talk_audience_check" CHECK ("agent"."talk_audience" in ('workspace', 'chosen'));--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_agent_id_check" CHECK ("room"."agent_id" is null or "room"."kind" = 'personal');