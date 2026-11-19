ALTER TABLE "user_photo" ALTER COLUMN "media_type" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "user_photo" ALTER COLUMN "content" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "user_photo" ADD CONSTRAINT "user_photo_content_check" CHECK (("user_photo"."content" is null) = ("user_photo"."media_type" is null));