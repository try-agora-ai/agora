ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_event_id_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_output_check_check";--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_started_at_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_outcome_check";--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "stopped_by" uuid;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_stopped_by_fk" FOREIGN KEY ("workspace_id","stopped_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_entry_workspace_id_event_id_run_stopped_key" ON "audit_entry" USING btree ("workspace_id","event_id") WHERE "audit_entry"."type" = 'run.stopped';--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked', 'access.requested', 'output_check.passed', 'output_check.flagged', 'output_check.failed', 'gate.released', 'gate.redone', 'gate.held', 'connection.removed', 'file.removed', 'tool.created', 'tool.token_replaced', 'tool.retired', 'approval.approved', 'approval.declined', 'run.stopped'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_event_id_check" CHECK (("audit_entry"."type" in ('access.requested', 'run.stopped')) = ("audit_entry"."event_id" is not null));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_output_check_check" CHECK (case when "audit_entry"."type" in ('output_check.passed', 'output_check.flagged')
        then "audit_entry"."run_id" is not null and "audit_entry"."latency_ms" is not null and "audit_entry"."latency_ms" >= 0
          and "audit_entry"."score" is not null and "audit_entry"."score" between 0 and 1 and "audit_entry"."reason" is null
        when "audit_entry"."type" = 'output_check.failed'
        then "audit_entry"."run_id" is not null and "audit_entry"."latency_ms" is not null and "audit_entry"."latency_ms" >= 0
          and "audit_entry"."score" is null and "audit_entry"."reason" is not null and "audit_entry"."reason" in ('timeout', 'error')
        when "audit_entry"."type" like 'gate.%' then "audit_entry"."latency_ms" is null and "audit_entry"."score" is null
        when "audit_entry"."type" like 'approval.%' or "audit_entry"."type" = 'run.stopped'
        then "audit_entry"."run_id" is not null and "audit_entry"."latency_ms" is null and "audit_entry"."score" is null and "audit_entry"."reason" is null
        else "audit_entry"."run_id" is null and "audit_entry"."latency_ms" is null and "audit_entry"."score" is null and "audit_entry"."reason" is null end);--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended', 'member.reinstated', 'approval.requested', 'approval.approved', 'approval.declined', 'approval.expired', 'action.finished', 'approval.cancelled'));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_stopped_by_check" CHECK ("run"."outcome" is null or "run"."outcome" not in ('stopped', 'removed_from_queue') or "run"."stopped_by" is not null);--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_started_at_check" CHECK (case when "run"."status" = 'queued' or "run"."outcome" = 'removed_from_queue' then "run"."started_at" is null else "run"."started_at" is not null end);--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_outcome_check" CHECK ("run"."outcome" is null or ("run"."status" = 'done' and "run"."outcome" in ('posted', 'requester_lost_access', 'agent_not_in_room', 'held')) or ("run"."status" = 'limit_reached' and "run"."outcome" in ('step_limit', 'active_time_limit', 'cost_limit')) or ("run"."status" = 'failed' and "run"."outcome" in ('model_unavailable', 'model_refused', 'timeout', 'unexpected_error', 'permissions_changed', 'held_by_gate')) or ("run"."status" = 'cancelled' and "run"."outcome" in ('partial_posted', 'nothing_posted', 'stopped', 'removed_from_queue')));