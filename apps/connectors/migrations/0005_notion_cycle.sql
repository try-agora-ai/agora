ALTER TABLE "notion_node" DROP CONSTRAINT "notion_node_status_check";--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "changes_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notion_node" ADD COLUMN "read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notion_node" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notion_node" ADD CONSTRAINT "notion_node_status_check" CHECK ("notion_node"."status" in ('pending', 'done', 'failed', 'removed'));