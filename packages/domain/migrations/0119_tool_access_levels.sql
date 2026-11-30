CREATE TABLE "agent_tool_access" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"level" text NOT NULL,
	"granted_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_tool_access_level_check" CHECK ("agent_tool_access"."level" in ('read_only', 'read_write', 'ask'))
);
--> statement-breakpoint
ALTER TABLE "usage_event" DROP CONSTRAINT "usage_event_source_check";--> statement-breakpoint
ALTER TABLE "tool_operation" DROP CONSTRAINT "tool_operation_access_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "tool_operation" ADD COLUMN "classified_by" text;--> statement-breakpoint
ALTER TABLE "approval" ADD COLUMN "by_level" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_tool_access" ADD CONSTRAINT "agent_tool_access_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tool_access" ADD CONSTRAINT "agent_tool_access_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tool_access" ADD CONSTRAINT "agent_tool_access_granted_by_fk" FOREIGN KEY ("workspace_id","granted_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_tool_access_agent_id_tool_id_key" ON "agent_tool_access" USING btree ("agent_id","tool_id");--> statement-breakpoint
CREATE INDEX "agent_tool_access_workspace_id_tool_id_idx" ON "agent_tool_access" USING btree ("workspace_id","tool_id");--> statement-breakpoint
CREATE INDEX "tool_operation_judge_pending_idx" ON "tool_operation" USING btree ("created_at") WHERE "tool_operation"."classified_by" = 'judge_pending' and "tool_operation"."status" = 'active';--> statement-breakpoint
CREATE INDEX "approval_by_level_tool_idx" ON "approval" USING btree ("workspace_id","tool_id","created_at") WHERE "approval"."by_level";--> statement-breakpoint
ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_source_check" CHECK ("usage_event"."source" in ('run', 'memory', 'turn_judge', 'tool_judge', 'call_notes', 'output_checker', 'assist', 'call_transcription', 'call_voice', 'call_session', 'meeting'));--> statement-breakpoint
ALTER TABLE "tool_operation" ADD CONSTRAINT "tool_operation_classified_by_check" CHECK ("tool_operation"."classified_by" in ('annotation', 'verb', 'judge', 'judge_pending', 'owner'));--> statement-breakpoint
ALTER TABLE "tool_operation" ADD CONSTRAINT "tool_operation_access_check" CHECK ("tool_operation"."access" in ('read', 'write', 'sensitive', 'off'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked', 'access.requested', 'output_check.passed', 'output_check.flagged', 'output_check.failed', 'gate.released', 'gate.redone', 'gate.held', 'connection.removed', 'file.removed', 'tool.created', 'tool.token_replaced', 'tool.retired', 'tool.account_connected', 'tool.account_disconnected', 'tool.account_withdrawn', 'approval.approved', 'approval.declined', 'approval.auto_approved', 'run.stopped', 'domain.added', 'domain.verified', 'domain.removed'));--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_by_level_check" CHECK (not "approval"."by_level" or ("approval"."rule_id" is null and "approval"."kind" = 'write'));