ALTER TABLE "run" DROP CONSTRAINT "run_status_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_finished_at_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_outcome_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_reason_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_dismissed_status_check";--> statement-breakpoint
DROP INDEX "run_undismissed_room_id_idx";--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "unknown_usage_calls" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "run_undismissed_room_id_idx" ON "run" USING btree ("room_id") WHERE ("run"."status" in ('limit_reached', 'failed') or ("run"."status" = 'cancelled' and "run"."outcome" = 'nothing_posted')) and "run"."dismissed_at" is null;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_unknown_usage_calls_check" CHECK ("run"."unknown_usage_calls" >= 0);--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_status_check" CHECK ("run"."status" in ('queued', 'working', 'done', 'limit_reached', 'failed', 'cancelled'));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_finished_at_check" CHECK (("run"."status" in ('done', 'limit_reached', 'failed', 'cancelled')) = ("run"."finished_at" is not null));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_outcome_check" CHECK ("run"."outcome" is null or ("run"."status" = 'done' and "run"."outcome" in ('posted', 'requester_lost_access', 'agent_not_in_room', 'held')) or ("run"."status" = 'limit_reached' and "run"."outcome" in ('step_limit', 'active_time_limit', 'cost_limit')) or ("run"."status" = 'failed' and "run"."outcome" in ('model_unavailable', 'model_refused', 'timeout', 'unexpected_error')) or ("run"."status" = 'cancelled' and "run"."outcome" in ('partial_posted', 'nothing_posted')));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_reason_check" CHECK ("run"."status" not in ('limit_reached', 'failed', 'cancelled') or "run"."outcome" is not null);--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_dismissed_status_check" CHECK ("run"."dismissed_at" is null or "run"."status" in ('limit_reached', 'failed') or ("run"."status" = 'cancelled' and "run"."outcome" = 'nothing_posted'));