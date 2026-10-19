CREATE TABLE "connector" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"data_source_id" uuid NOT NULL,
	"credential_id" uuid NOT NULL,
	"selection" text[] DEFAULT '{}'::text[] NOT NULL,
	"sync_id" uuid,
	"sync_status" text NOT NULL,
	"sync_started_at" timestamp with time zone,
	"sync_finished_at" timestamp with time zone,
	"sync_error_code" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connector_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "connector_provider_check" CHECK ("connector"."provider" in ('notion')),
	CONSTRAINT "connector_sync_status_check" CHECK ("connector"."sync_status" in ('not_started', 'syncing', 'synced', 'error')),
	CONSTRAINT "connector_sync_error_check" CHECK (("connector"."sync_status" = 'error') = ("connector"."sync_error_code" is not null))
);
--> statement-breakpoint
CREATE TABLE "notion_node" (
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
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "notion_node_connector_node_key" UNIQUE("workspace_id","connector_id","node_id"),
	CONSTRAINT "notion_node_kind_check" CHECK ("notion_node"."kind" in ('page', 'database')),
	CONSTRAINT "notion_node_status_check" CHECK ("notion_node"."status" in ('pending', 'done', 'failed')),
	CONSTRAINT "notion_node_failure_check" CHECK (("notion_node"."status" = 'failed') = ("notion_node"."failure_code" is not null))
);
--> statement-breakpoint
ALTER TABLE "notion_node" ADD CONSTRAINT "notion_node_connector_fk" FOREIGN KEY ("workspace_id","connector_id") REFERENCES "public"."connector"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notion_node" ADD CONSTRAINT "notion_node_upsert_fk" FOREIGN KEY ("workspace_id","upsert_id") REFERENCES "public"."document_upsert"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notion_node_pending_idx" ON "notion_node" USING btree ("workspace_id","connector_id","sync_id","status");