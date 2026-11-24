CREATE TABLE "usage_debit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"usage_key" text NOT NULL,
	"run_id" uuid NOT NULL,
	"amount_millicredits" bigint NOT NULL,
	"applied" boolean NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "usage_debit_kind_check" CHECK ("usage_debit"."kind" in ('debit', 'refund')),
	CONSTRAINT "usage_debit_amount_check" CHECK ("usage_debit"."amount_millicredits" >= 0),
	CONSTRAINT "usage_debit_reason_check" CHECK (("usage_debit"."applied" and "usage_debit"."reason" is null) or (not "usage_debit"."applied" and "usage_debit"."reason" in ('enforcement_off', 'internal_plan', 'subscription', 'unknown_usage', 'no_grant')))
);
--> statement-breakpoint
ALTER TABLE "credit_balance" DROP CONSTRAINT "credit_balance_available_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_started_at_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_outcome_check";--> statement-breakpoint
ALTER TABLE "usage_debit" ADD CONSTRAINT "usage_debit_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "usage_debit_workspace_id_kind_usage_key_key" ON "usage_debit" USING btree ("workspace_id","kind","usage_key");--> statement-breakpoint
CREATE INDEX "usage_debit_workspace_id_run_id_idx" ON "usage_debit" USING btree ("workspace_id","run_id");--> statement-breakpoint
ALTER TABLE "credit_balance" ADD CONSTRAINT "credit_balance_available_check" CHECK ("credit_balance"."available_millicredits" >= -1000000000000);--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_started_at_check" CHECK (case when "run"."status" = 'queued' or "run"."outcome" = 'removed_from_queue' then "run"."started_at" is null when "run"."outcome" = 'credit_limit' then true else "run"."started_at" is not null end);--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_outcome_check" CHECK ("run"."outcome" is null or ("run"."status" = 'done' and "run"."outcome" in ('posted', 'requester_lost_access', 'agent_not_in_room', 'held')) or ("run"."status" = 'limit_reached' and "run"."outcome" in ('step_limit', 'active_time_limit', 'cost_limit', 'credit_limit')) or ("run"."status" = 'failed' and "run"."outcome" in ('model_unavailable', 'model_refused', 'timeout', 'unexpected_error', 'permissions_changed', 'held_by_gate')) or ("run"."status" = 'cancelled' and "run"."outcome" in ('partial_posted', 'nothing_posted', 'stopped', 'removed_from_queue')));--> statement-breakpoint
-- #1332 (ADR-0151): a use's debit and its refund are written once and never changed or deleted, by any code path or by
-- hand. TRUNCATE, used only by the tests to empty their database, does not fire row triggers.
CREATE FUNCTION "usage_debit_refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'usage_debit only receives inserts: % refused', TG_OP USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "usage_debit_append_only" BEFORE UPDATE OR DELETE ON "usage_debit"
	FOR EACH ROW EXECUTE FUNCTION "usage_debit_refuse_change"();
