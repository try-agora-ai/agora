CREATE TABLE "agent_credit_cap" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"daily_credits" integer,
	"cycle_credits" integer,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_credit_cap_mode_check" CHECK ("agent_credit_cap"."mode" in ('hard', 'warn')),
	CONSTRAINT "agent_credit_cap_credits_check" CHECK (("agent_credit_cap"."daily_credits" is null or "agent_credit_cap"."daily_credits" > 0) and ("agent_credit_cap"."cycle_credits" is null or "agent_credit_cap"."cycle_credits" > 0))
);
--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_started_at_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_outcome_check";--> statement-breakpoint
ALTER TABLE "agent_credit_cap" ADD CONSTRAINT "agent_credit_cap_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_credit_cap" ADD CONSTRAINT "agent_credit_cap_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_credit_cap" ADD CONSTRAINT "agent_credit_cap_updated_by_fk" FOREIGN KEY ("workspace_id","updated_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_credit_cap_workspace_id_agent_id_key" ON "agent_credit_cap" USING btree ("workspace_id","agent_id");--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_started_at_check" CHECK (case when "run"."status" = 'queued' or "run"."outcome" = 'removed_from_queue' then "run"."started_at" is null when "run"."outcome" in ('credit_limit', 'plan_held', 'agent_cap') then true else "run"."started_at" is not null end);--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_outcome_check" CHECK ("run"."outcome" is null or ("run"."status" = 'done' and "run"."outcome" in ('posted', 'requester_lost_access', 'agent_not_in_room', 'held')) or ("run"."status" = 'limit_reached' and "run"."outcome" in ('step_limit', 'active_time_limit', 'cost_limit', 'credit_limit', 'plan_held', 'agent_cap')) or ("run"."status" = 'failed' and "run"."outcome" in ('model_unavailable', 'model_refused', 'timeout', 'unexpected_error', 'permissions_changed', 'held_by_gate')) or ("run"."status" = 'cancelled' and "run"."outcome" in ('partial_posted', 'nothing_posted', 'stopped', 'removed_from_queue')));