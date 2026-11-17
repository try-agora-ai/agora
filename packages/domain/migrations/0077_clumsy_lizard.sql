CREATE TABLE "approval_rule" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"room_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"revoked_by" uuid,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "approval_rule_revoked_check" CHECK (("approval_rule"."revoked_by" is null) = ("approval_rule"."revoked_at" is null))
);
--> statement-breakpoint
ALTER TABLE "tool_operation" DROP CONSTRAINT "tool_operation_access_check";--> statement-breakpoint
ALTER TABLE "approval" ADD COLUMN "decline_reason" text;--> statement-breakpoint
ALTER TABLE "approval" ADD COLUMN "rule_id" uuid;--> statement-breakpoint
ALTER TABLE "approval_rule" ADD CONSTRAINT "approval_rule_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_rule" ADD CONSTRAINT "approval_rule_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_rule" ADD CONSTRAINT "approval_rule_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_rule" ADD CONSTRAINT "approval_rule_created_by_fk" FOREIGN KEY ("workspace_id","created_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_rule" ADD CONSTRAINT "approval_rule_revoked_by_fk" FOREIGN KEY ("workspace_id","revoked_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_rule_workspace_id_id_key" ON "approval_rule" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE INDEX "approval_rule_active_idx" ON "approval_rule" USING btree ("workspace_id","agent_id","tool_id","operation") WHERE "approval_rule"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_rule_fk" FOREIGN KEY ("workspace_id","rule_id") REFERENCES "public"."approval_rule"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_operation" ADD CONSTRAINT "tool_operation_access_check" CHECK ("tool_operation"."access" in ('read', 'write', 'off'));--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_decline_reason_check" CHECK ("approval"."decline_reason" is null or ("approval"."status" = 'declined' and char_length("approval"."decline_reason") <= 500));--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_rule_check" CHECK ("approval"."rule_id" is null or "approval"."kind" = 'write');