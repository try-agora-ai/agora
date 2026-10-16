ALTER TABLE "run" ADD COLUMN "steps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "active_ms" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "input_tokens" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "output_tokens" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "cost_micro_usd" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "run_workspace_id_created_at_idx" ON "run" USING btree ("workspace_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_spent_check" CHECK ("run"."steps" >= 0 and "run"."active_ms" >= 0 and "run"."input_tokens" >= 0 and "run"."output_tokens" >= 0 and "run"."cost_micro_usd" >= 0);