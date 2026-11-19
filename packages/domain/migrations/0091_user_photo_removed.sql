ALTER TABLE "user_photo" DROP CONSTRAINT "user_photo_user_id_unique";--> statement-breakpoint
ALTER TABLE "user_photo" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_photo" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "user_photo_user_id_active_key" ON "user_photo" USING btree ("user_id") WHERE "user_photo"."status" = 'active';--> statement-breakpoint
ALTER TABLE "user_photo" ADD CONSTRAINT "user_photo_status_check" CHECK ("user_photo"."status" in ('active', 'removed'));--> statement-breakpoint
ALTER TABLE "user_photo" ADD CONSTRAINT "user_photo_removed_at_check" CHECK (("user_photo"."status" = 'removed') = ("user_photo"."removed_at" is not null));