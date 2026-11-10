CREATE TABLE "room_memory_maintenance" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"processed_through_seq" bigint NOT NULL,
	"hygiene_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "room_memory_maintenance_room_key" UNIQUE("workspace_id","room_id"),
	CONSTRAINT "room_memory_maintenance_cursor_check" CHECK ("room_memory_maintenance"."processed_through_seq" >= 0)
);
--> statement-breakpoint
ALTER TABLE "room_memory_maintenance" ADD CONSTRAINT "room_memory_maintenance_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_memory_maintenance" ADD CONSTRAINT "room_memory_maintenance_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;