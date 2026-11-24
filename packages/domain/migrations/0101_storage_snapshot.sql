CREATE TABLE "storage_snapshot" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"day" date NOT NULL,
	"files" integer NOT NULL,
	"file_bytes" bigint NOT NULL,
	"attachments" integer NOT NULL,
	"attachment_bytes" bigint NOT NULL,
	"documents" integer NOT NULL,
	"text_bytes" bigint NOT NULL,
	"chunks" integer NOT NULL,
	"data_sources" jsonb NOT NULL,
	"collections" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "storage_snapshot_workspace_id_day_key" UNIQUE("workspace_id","day"),
	CONSTRAINT "storage_snapshot_counts_check" CHECK ("storage_snapshot"."files" >= 0 and "storage_snapshot"."file_bytes" >= 0 and "storage_snapshot"."attachments" >= 0 and "storage_snapshot"."attachment_bytes" >= 0 and "storage_snapshot"."documents" >= 0 and "storage_snapshot"."text_bytes" >= 0 and "storage_snapshot"."chunks" >= 0)
);
--> statement-breakpoint
ALTER TABLE "storage_snapshot" ADD CONSTRAINT "storage_snapshot_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;