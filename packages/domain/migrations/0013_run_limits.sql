ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_status_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_finished_at_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_outcome_check";--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "dismissed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "dismissed_by" uuid;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_dismissed_by_fk" FOREIGN KEY ("workspace_id","dismissed_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_undismissed_room_id_idx" ON "run" USING btree ("room_id") WHERE "run"."status" in ('limit_reached', 'failed') and "run"."dismissed_at" is null;--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed'));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_reason_check" CHECK ("run"."status" not in ('limit_reached', 'failed') or "run"."outcome" is not null);--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_dismissed_check" CHECK (("run"."dismissed_at" is null) = ("run"."dismissed_by" is null));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_dismissed_status_check" CHECK ("run"."dismissed_at" is null or "run"."status" in ('limit_reached', 'failed'));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_status_check" CHECK ("run"."status" in ('queued', 'working', 'done', 'limit_reached', 'failed'));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_finished_at_check" CHECK (("run"."status" in ('done', 'limit_reached', 'failed')) = ("run"."finished_at" is not null));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_outcome_check" CHECK ("run"."outcome" is null or ("run"."status" = 'done' and "run"."outcome" in ('posted', 'requester_lost_access', 'agent_not_in_room', 'held')) or ("run"."status" = 'limit_reached' and "run"."outcome" in ('step_limit', 'active_time_limit', 'cost_limit')) or ("run"."status" = 'failed' and "run"."outcome" in ('model_unavailable', 'model_refused', 'timeout', 'unexpected_error')));