CREATE TABLE "approval" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"park" integer NOT NULL,
	"tool_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"args_hash" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"action_status" text,
	CONSTRAINT "approval_status_check" CHECK ("approval"."status" in ('pending', 'approved', 'declined', 'expired', 'cancelled')),
	CONSTRAINT "approval_park_check" CHECK ("approval"."park" > 0),
	CONSTRAINT "approval_decided_check" CHECK (("approval"."status" in ('approved', 'declined')) = ("approval"."decided_by" is not null) and ("approval"."decided_by" is null) = ("approval"."decided_at" is null)),
	CONSTRAINT "approval_action_status_check" CHECK ("approval"."action_status" is null or ("approval"."status" = 'approved' and "approval"."action_status" in ('executing', 'executed', 'failed', 'interrupted', 'not_allowed')))
);
--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_output_check_check";--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_status_check";--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_run_fk" FOREIGN KEY ("workspace_id","run_id") REFERENCES "public"."run"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_decided_by_fk" FOREIGN KEY ("workspace_id","decided_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_run_id_park_key" ON "approval" USING btree ("run_id","park");--> statement-breakpoint
CREATE INDEX "approval_decided_at_idx" ON "approval" USING btree ("decided_at") WHERE "approval"."status" in ('approved', 'declined') and "approval"."action_status" is null;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked', 'access.requested', 'output_check.passed', 'output_check.flagged', 'output_check.failed', 'gate.released', 'gate.redone', 'gate.held', 'connection.removed', 'file.removed', 'tool.created', 'tool.token_replaced', 'tool.retired', 'approval.approved', 'approval.declined'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_output_check_check" CHECK (case when "audit_entry"."type" in ('output_check.passed', 'output_check.flagged')
        then "audit_entry"."run_id" is not null and "audit_entry"."latency_ms" is not null and "audit_entry"."latency_ms" >= 0
          and "audit_entry"."score" is not null and "audit_entry"."score" between 0 and 1 and "audit_entry"."reason" is null
        when "audit_entry"."type" = 'output_check.failed'
        then "audit_entry"."run_id" is not null and "audit_entry"."latency_ms" is not null and "audit_entry"."latency_ms" >= 0
          and "audit_entry"."score" is null and "audit_entry"."reason" is not null and "audit_entry"."reason" in ('timeout', 'error')
        when "audit_entry"."type" like 'gate.%' then "audit_entry"."latency_ms" is null and "audit_entry"."score" is null
        when "audit_entry"."type" like 'approval.%'
        then "audit_entry"."run_id" is not null and "audit_entry"."latency_ms" is null and "audit_entry"."score" is null and "audit_entry"."reason" is null
        else "audit_entry"."run_id" is null and "audit_entry"."latency_ms" is null and "audit_entry"."score" is null and "audit_entry"."reason" is null end);--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended', 'member.reinstated', 'approval.requested', 'approval.approved', 'approval.declined', 'approval.expired', 'action.finished'));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_status_check" CHECK ("run"."status" in ('queued', 'working', 'awaiting_approval', 'done', 'limit_reached', 'failed', 'cancelled'));