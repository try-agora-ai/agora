ALTER TABLE "run" ADD COLUMN "billing_path" text;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_billing_path_check" CHECK ("run"."billing_path" in ('api', 'subscription'));