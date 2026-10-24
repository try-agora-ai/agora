CREATE TABLE "notion_root" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"node_id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "notion_root_connector_node_key" UNIQUE("workspace_id","connector_id","node_id"),
	CONSTRAINT "notion_root_kind_check" CHECK ("notion_root"."kind" in ('page', 'database'))
);
--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "roots_read_id" uuid;--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "roots_read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "roots_read_error_code" text;--> statement-breakpoint
ALTER TABLE "notion_root" ADD CONSTRAINT "notion_root_connector_fk" FOREIGN KEY ("workspace_id","connector_id") REFERENCES "public"."connector"("workspace_id","id") ON DELETE no action ON UPDATE no action;