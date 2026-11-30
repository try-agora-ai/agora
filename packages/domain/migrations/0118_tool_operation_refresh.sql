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
ALTER TABLE "tool" DROP CONSTRAINT "tool_workspace_id_prefix_key";--> statement-breakpoint
ALTER TABLE "workspace_feature" DROP CONSTRAINT "workspace_feature_feature_check";--> statement-breakpoint
ALTER TABLE "tool_operation" ADD COLUMN "fingerprint" text;--> statement-breakpoint
ALTER TABLE "tool_operation" ADD COLUMN "contract_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tool_operation_change" ADD CONSTRAINT "tool_operation_change_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tool_operation_change_workspace_id_tool_id_created_at_idx" ON "tool_operation_change" USING btree ("workspace_id","tool_id","created_at");--> statement-breakpoint
ALTER TABLE "tool" DROP COLUMN "prefix";--> statement-breakpoint
ALTER TABLE "workspace_feature" ADD CONSTRAINT "workspace_feature_feature_check" CHECK ("workspace_feature"."feature" in ('subscription_models'));