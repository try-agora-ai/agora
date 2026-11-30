ALTER TABLE "workspace_onboarding" ADD COLUMN "company_area" text;--> statement-breakpoint
ALTER TABLE "workspace_onboarding" ADD COLUMN "knowledge_step_done_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_onboarding" ADD COLUMN "plan_step_done_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_onboarding" ADD CONSTRAINT "workspace_onboarding_company_area_check" CHECK ("workspace_onboarding"."company_area" is null or "workspace_onboarding"."company_area" in ('support', 'sales', 'marketing', 'operations', 'product', 'engineering', 'other'));--> statement-breakpoint
-- #1412 (ADR-0172): a first run begun before the knowledge and plan steps keeps the three steps it began with.
UPDATE "workspace_onboarding" SET "knowledge_step_done_at" = now(), "plan_step_done_at" = now();
