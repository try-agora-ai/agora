CREATE TABLE "drive_node" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"node_id" text NOT NULL,
	"kind" text NOT NULL,
	"parents" text[] NOT NULL,
	"sync_id" uuid NOT NULL,
	"status" text NOT NULL,
	"upsert_id" uuid,
	"text_cut" boolean DEFAULT false NOT NULL,
	"failure_code" text,
	"skip_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "drive_node_connector_node_key" UNIQUE("workspace_id","connector_id","node_id"),
	CONSTRAINT "drive_node_kind_check" CHECK ("drive_node"."kind" in ('shared_drive', 'folder', 'file')),
	CONSTRAINT "drive_node_status_check" CHECK ("drive_node"."status" in ('pending', 'done', 'failed', 'skipped')),
	CONSTRAINT "drive_node_failure_check" CHECK (("drive_node"."status" = 'failed') = ("drive_node"."failure_code" is not null)),
	CONSTRAINT "drive_node_skip_check" CHECK (("drive_node"."status" = 'skipped') = ("drive_node"."skip_reason" is not null) and "drive_node"."skip_reason" in ('unsupported_type', 'too_large'))
);
--> statement-breakpoint
ALTER TABLE "connector" DROP CONSTRAINT "connector_provider_check";--> statement-breakpoint
ALTER TABLE "drive_node" ADD CONSTRAINT "drive_node_connector_fk" FOREIGN KEY ("workspace_id","connector_id") REFERENCES "public"."connector"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_node" ADD CONSTRAINT "drive_node_upsert_fk" FOREIGN KEY ("workspace_id","upsert_id") REFERENCES "public"."document_upsert"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "drive_node_pending_idx" ON "drive_node" USING btree ("workspace_id","connector_id","sync_id","status");--> statement-breakpoint
ALTER TABLE "connector" ADD CONSTRAINT "connector_provider_check" CHECK ("connector"."provider" in ('notion', 'google_drive'));