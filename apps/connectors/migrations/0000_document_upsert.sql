CREATE TABLE "document_upsert" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	"document_id" text NOT NULL,
	"payload_key" text NOT NULL,
	"status" text NOT NULL,
	"text_bytes" bigint,
	"attempts" integer DEFAULT 0 NOT NULL,
	"failure_code" text,
	"created_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "document_upsert_status_check" CHECK ("document_upsert"."status" in ('queued', 'indexed', 'truncated', 'failed')),
	CONSTRAINT "document_upsert_finished_check" CHECK (("document_upsert"."status" = 'queued') = ("document_upsert"."finished_at" is null) and ("document_upsert"."status" = 'failed') = ("document_upsert"."failure_code" is not null))
);
--> statement-breakpoint
CREATE INDEX "document_upsert_document_idx" ON "document_upsert" USING btree ("workspace_id","data_source_id","document_id","created_at");