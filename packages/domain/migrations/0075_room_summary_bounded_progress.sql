ALTER TABLE "room_summary" ADD COLUMN "complete" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "room_summary" ADD COLUMN "message_offset" integer DEFAULT 0 NOT NULL;