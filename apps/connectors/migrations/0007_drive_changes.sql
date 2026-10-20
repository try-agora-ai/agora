CREATE TABLE "drive_cursor" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"sync_id" uuid NOT NULL,
	"drive_id" text,
	"page_token" text NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "drive_cursor_connector_drive_key" UNIQUE NULLS NOT DISTINCT("workspace_id","connector_id","drive_id")
);
--> statement-breakpoint
ALTER TABLE "drive_node" DROP CONSTRAINT "drive_node_status_check";--> statement-breakpoint
ALTER TABLE "drive_node" ADD COLUMN "modified_time" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "drive_node" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "drive_node" ADD COLUMN "removal_id" uuid;--> statement-breakpoint
ALTER TABLE "drive_cursor" ADD CONSTRAINT "drive_cursor_connector_fk" FOREIGN KEY ("workspace_id","connector_id") REFERENCES "public"."connector"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_node" ADD CONSTRAINT "drive_node_status_check" CHECK ("drive_node"."status" in ('pending', 'done', 'failed', 'skipped', 'removing', 'removed'));