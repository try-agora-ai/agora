ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_output_check_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_outcome_check";--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "redo_count" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_entry_workspace_id_run_id_gate_end_key" ON "audit_entry" USING btree ("workspace_id","run_id") WHERE "audit_entry"."type" in ('gate.released', 'gate.held');--> statement-breakpoint
CREATE UNIQUE INDEX "audit_entry_workspace_id_run_id_redo_count_gate_redone_key" ON "audit_entry" USING btree ("workspace_id","run_id","redo_count") WHERE "audit_entry"."type" = 'gate.redone';--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_gate_check" CHECK (case when "audit_entry"."type" = 'gate.released'
        then "audit_entry"."run_id" is not null and "audit_entry"."reason" is null and "audit_entry"."redo_count" is null
        when "audit_entry"."type" = 'gate.redone'
        then "audit_entry"."run_id" is not null and "audit_entry"."redo_count" is not null and "audit_entry"."redo_count" >= 1
          and "audit_entry"."reason" is not null and "audit_entry"."reason" in ('permissions_changed', 'citation_outside_room')
        when "audit_entry"."type" = 'gate.held'
        then "audit_entry"."run_id" is not null and "audit_entry"."redo_count" is null
          and "audit_entry"."reason" is not null and "audit_entry"."reason" in ('permissions_changed', 'citation_outside_room')
        else "audit_entry"."redo_count" is null end);--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked', 'access.requested', 'output_check.passed', 'output_check.flagged', 'output_check.failed', 'gate.released', 'gate.redone', 'gate.held'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_output_check_check" CHECK (case when "audit_entry"."type" in ('output_check.passed', 'output_check.flagged')
        then "audit_entry"."run_id" is not null and "audit_entry"."latency_ms" is not null and "audit_entry"."latency_ms" >= 0
          and "audit_entry"."score" is not null and "audit_entry"."score" between 0 and 1 and "audit_entry"."reason" is null
        when "audit_entry"."type" = 'output_check.failed'
        then "audit_entry"."run_id" is not null and "audit_entry"."latency_ms" is not null and "audit_entry"."latency_ms" >= 0
          and "audit_entry"."score" is null and "audit_entry"."reason" is not null and "audit_entry"."reason" in ('timeout', 'error')
        when "audit_entry"."type" like 'gate.%' then "audit_entry"."latency_ms" is null and "audit_entry"."score" is null
        else "audit_entry"."run_id" is null and "audit_entry"."latency_ms" is null and "audit_entry"."score" is null and "audit_entry"."reason" is null end);--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_outcome_check" CHECK ("run"."outcome" is null or ("run"."status" = 'done' and "run"."outcome" in ('posted', 'requester_lost_access', 'agent_not_in_room', 'held')) or ("run"."status" = 'limit_reached' and "run"."outcome" in ('step_limit', 'active_time_limit', 'cost_limit')) or ("run"."status" = 'failed' and "run"."outcome" in ('model_unavailable', 'model_refused', 'timeout', 'unexpected_error', 'permissions_changed', 'held_by_gate')) or ("run"."status" = 'cancelled' and "run"."outcome" in ('partial_posted', 'nothing_posted')));