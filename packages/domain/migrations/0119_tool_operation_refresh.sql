CREATE TABLE "tool_operation_change" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"operation_name" text NOT NULL,
	"change" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tool_operation_change_change_check" CHECK ("tool_operation_change"."change" in ('added', 'changed', 'removed')),
	CONSTRAINT "tool_operation_change_states_check" CHECK (("tool_operation_change"."before" is null) = ("tool_operation_change"."change" = 'added') and ("tool_operation_change"."after" is null) = ("tool_operation_change"."change" = 'removed'))
);
--> statement-breakpoint
ALTER TABLE "tool_operation" ADD COLUMN "fingerprint" text;--> statement-breakpoint
ALTER TABLE "tool_operation" ADD COLUMN "revision_id" uuid;--> statement-breakpoint
ALTER TABLE "approval" ADD COLUMN "operation_revision_id" uuid;--> statement-breakpoint
ALTER TABLE "approval_rule" ADD COLUMN "operation_revision_id" uuid;--> statement-breakpoint
ALTER TABLE "tool_operation_change" ADD CONSTRAINT "tool_operation_change_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tool_operation_change_workspace_id_tool_id_created_at_idx" ON "tool_operation_change" USING btree ("workspace_id","tool_id","created_at");--> statement-breakpoint
-- #1407 (reviewed by hand): what was approved or allowed before the revisions existed was for the operation as it is
-- now, whose revision is its id while revision_id is null, only when that row already existed then: a row added after
-- the approval or the rule (the operation left and came back under the same name) is another revision. Otherwise, or
-- for an operation the Tool no longer offers, it stays null and approves nothing. A contract changed in place before
-- this migration left no trace, and is not told apart (a risk the orchestrator accepted, ADR-0063 amended).
UPDATE "approval" SET "operation_revision_id" = "tool_operation"."id" FROM "tool_operation" WHERE "tool_operation"."workspace_id" = "approval"."workspace_id" AND "tool_operation"."tool_id" = "approval"."tool_id" AND "tool_operation"."name" = "approval"."operation" AND "tool_operation"."status" = 'active' AND "tool_operation"."created_at" <= "approval"."created_at";--> statement-breakpoint
UPDATE "approval_rule" SET "operation_revision_id" = "tool_operation"."id" FROM "tool_operation" WHERE "tool_operation"."workspace_id" = "approval_rule"."workspace_id" AND "tool_operation"."tool_id" = "approval_rule"."tool_id" AND "tool_operation"."name" = "approval_rule"."operation" AND "tool_operation"."status" = 'active' AND "tool_operation"."created_at" <= "approval_rule"."created_at";
