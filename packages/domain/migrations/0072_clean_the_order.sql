CREATE TABLE "room_summary" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"through_seq" bigint NOT NULL,
	"increment" bigint NOT NULL,
	"summary" text NOT NULL,
	"record" text NOT NULL,
	"source_seqs" bigint[] NOT NULL,
	"memory_state" text NOT NULL,
	"invalidated_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "room_summary_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "room_summary_increment_key" UNIQUE("workspace_id","room_id","increment"),
	CONSTRAINT "room_summary_limits_check" CHECK (length("room_summary"."summary") <= 6000 and length("room_summary"."record") <= 7800),
	CONSTRAINT "room_summary_cursor_check" CHECK ("room_summary"."through_seq" > 0 and "room_summary"."increment" > 0)
);
--> statement-breakpoint
ALTER TABLE "room_summary" ADD CONSTRAINT "room_summary_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_summary" ADD CONSTRAINT "room_summary_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;