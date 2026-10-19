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
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "uploaded_file_kind_check" CHECK ("uploaded_file"."kind" in ('md', 'txt'))
);
--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_upsert_id_document_upsert_id_fk" FOREIGN KEY ("upsert_id") REFERENCES "public"."document_upsert"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "uploaded_file_connection_idx" ON "uploaded_file" USING btree ("workspace_id","connection_id","created_at");