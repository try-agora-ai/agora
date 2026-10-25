ALTER TABLE "connector" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connector" ADD CONSTRAINT "connector_status_check" CHECK ("connector"."status" in ('active', 'removed'));--> statement-breakpoint
ALTER TABLE "connector" ADD CONSTRAINT "connector_removed_at_check" CHECK (("connector"."status" = 'removed') = ("connector"."removed_at" is not null));--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_status_check" CHECK ("uploaded_file"."status" in ('active', 'removed'));--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_removed_at_check" CHECK (("uploaded_file"."status" = 'removed') = ("uploaded_file"."removed_at" is not null));