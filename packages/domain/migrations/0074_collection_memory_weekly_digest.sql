CREATE TABLE "collection_memory_digest" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"week_start" timestamp with time zone NOT NULL,
	"entries" jsonb NOT NULL,
	"cleared_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "collection_memory_digest_week_key" UNIQUE("workspace_id","collection_id","week_start")
);
--> statement-breakpoint
ALTER TABLE "collection_memory_digest" ADD CONSTRAINT "collection_memory_digest_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_memory_digest" ADD CONSTRAINT "collection_memory_digest_workspace_id_collection_id_collection_workspace_id_id_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;