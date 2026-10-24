ALTER TABLE "connector" ADD COLUMN "needs_reconnecting_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "drive_node" ADD COLUMN "skipped_name" text;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "uploaded_by" uuid;--> statement-breakpoint
ALTER TABLE "connector" ADD CONSTRAINT "connector_needs_reconnecting_since_check" CHECK ("connector"."connection_state" = 'needs_reconnecting' or "connector"."needs_reconnecting_since" is null);--> statement-breakpoint
ALTER TABLE "drive_node" ADD CONSTRAINT "drive_node_skipped_name_check" CHECK ("drive_node"."status" = 'skipped' or "drive_node"."skipped_name" is null);