ALTER TABLE "collection" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "collection" ADD COLUMN "audience" text DEFAULT 'restricted' NOT NULL;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_audience_check" CHECK ("collection"."audience" in ('open', 'restricted'));
--> statement-breakpoint
ALTER TABLE "collection_grant" ADD COLUMN "role" text DEFAULT 'reader' NOT NULL;--> statement-breakpoint
ALTER TABLE "collection_grant" ADD CONSTRAINT "collection_grant_role_check" CHECK ("collection_grant"."role" in ('reader', 'maintainer'));