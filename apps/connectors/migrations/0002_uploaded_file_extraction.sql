ALTER TABLE "uploaded_file" DROP CONSTRAINT "uploaded_file_kind_check";--> statement-breakpoint
ALTER TABLE "uploaded_file" ALTER COLUMN "upsert_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "extraction_failure_code" text;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_upsert_or_failure_check" CHECK (("uploaded_file"."upsert_id" is null) = ("uploaded_file"."extraction_failure_code" is not null));--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_kind_check" CHECK ("uploaded_file"."kind" in ('md', 'txt', 'pdf', 'docx', 'pptx', 'csv'));