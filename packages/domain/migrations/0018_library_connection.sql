CREATE TABLE "connection" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"data_source_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "connection_kind_check" CHECK ("connection"."kind" in ('files', 'notion', 'google_drive')),
	CONSTRAINT "connection_status_check" CHECK ("connection"."status" in ('active', 'removed')),
	CONSTRAINT "connection_removed_at_check" CHECK (("connection"."status" = 'removed') = ("connection"."removed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connection_workspace_id_files_active_key" ON "connection" USING btree ("workspace_id") WHERE "connection"."kind" = 'files' and "connection"."status" = 'active';