CREATE TABLE "message_attachment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"blob_key" text NOT NULL,
	"uploaded_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "message_attachment_kind_check" CHECK ("message_attachment"."kind" in ('png', 'jpg', 'gif', 'webp', 'pdf', 'txt', 'md', 'csv', 'docx', 'pptx', 'xlsx'))
);
--> statement-breakpoint
CREATE INDEX "message_attachment_room_idx" ON "message_attachment" USING btree ("workspace_id","room_id");