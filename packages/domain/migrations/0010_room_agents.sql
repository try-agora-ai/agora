CREATE TABLE "room_agent" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "room_agent_status_check" CHECK ("room_agent"."status" in ('active', 'removed')),
	CONSTRAINT "room_agent_removed_at_check" CHECK (("room_agent"."status" = 'removed') = ("room_agent"."removed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "room_member" ADD COLUMN "last_read_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "room_agent" ADD CONSTRAINT "room_agent_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_agent" ADD CONSTRAINT "room_agent_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_agent" ADD CONSTRAINT "room_agent_added_by_fk" FOREIGN KEY ("workspace_id","added_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_agent_room_id_agent_id_active_key" ON "room_agent" USING btree ("room_id","agent_id") WHERE "room_agent"."status" = 'active';--> statement-breakpoint
CREATE INDEX "room_agent_workspace_id_agent_id_idx" ON "room_agent" USING btree ("workspace_id","agent_id");