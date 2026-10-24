ALTER TABLE "document_upsert" ADD COLUMN "launch_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "document_upsert" ADD COLUMN "launch_recoveries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "document_upsert" ADD COLUMN "next_recovery_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "document_upsert_recovery_idx" ON "document_upsert" USING btree ("next_recovery_at") WHERE "document_upsert"."status" = 'queued' and "document_upsert"."launch_confirmed_at" is null;