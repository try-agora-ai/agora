ALTER TABLE "document_upsert" ADD CONSTRAINT "document_upsert_workspace_id_id_key" UNIQUE("workspace_id","id");--> statement-breakpoint
CREATE TABLE "uploaded_file" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"blob_key" text NOT NULL,
	"upsert_id" uuid NOT NULL,
	"text_cut" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "uploaded_file_kind_check" CHECK ("uploaded_file"."kind" in ('md', 'txt'))
);
--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_upsert_fk" FOREIGN KEY ("workspace_id","upsert_id") REFERENCES "public"."document_upsert"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "uploaded_file_connection_idx" ON "uploaded_file" USING btree ("workspace_id","connection_id","created_at");