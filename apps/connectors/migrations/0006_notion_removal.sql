ALTER TABLE "notion_node" DROP CONSTRAINT "notion_node_status_check";--> statement-breakpoint
ALTER TABLE "notion_node" ADD COLUMN "removal_id" uuid;--> statement-breakpoint
ALTER TABLE "notion_node" ADD CONSTRAINT "notion_node_status_check" CHECK ("notion_node"."status" in ('pending', 'done', 'failed', 'removing', 'removed'));