CREATE TABLE "tool" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"name" text NOT NULL,
	"server_url" text NOT NULL,
	"audience_collection_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"retired_by" uuid,
	"retired_at" timestamp with time zone,
	CONSTRAINT "tool_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "tool_connection_id_key" UNIQUE("connection_id"),
	CONSTRAINT "tool_status_check" CHECK ("tool"."status" in ('active', 'retired')),
	CONSTRAINT "tool_retired_at_check" CHECK (("tool"."status" = 'retired') = ("tool"."retired_at" is not null)),
	CONSTRAINT "tool_retired_by_check" CHECK (("tool"."retired_at" is null) = ("tool"."retired_by" is null))
);
--> statement-breakpoint
CREATE TABLE "tool_operation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"input_schema" jsonb NOT NULL,
	"access" text NOT NULL,
	"read_only_hint" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "tool_operation_access_check" CHECK ("tool_operation"."access" in ('read', 'write')),
	CONSTRAINT "tool_operation_status_check" CHECK ("tool_operation"."status" in ('active', 'removed')),
	CONSTRAINT "tool_operation_removed_at_check" CHECK (("tool_operation"."status" = 'removed') = ("tool_operation"."removed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "connection" DROP CONSTRAINT "connection_kind_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_subject_check";--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "tool_id" uuid;--> statement-breakpoint
ALTER TABLE "tool" ADD CONSTRAINT "tool_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool" ADD CONSTRAINT "tool_audience_collection_fk" FOREIGN KEY ("workspace_id","audience_collection_id") REFERENCES "public"."collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool" ADD CONSTRAINT "tool_retired_by_fk" FOREIGN KEY ("workspace_id","retired_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_operation" ADD CONSTRAINT "tool_operation_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tool_workspace_id_idx" ON "tool" USING btree ("workspace_id") WHERE "tool"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "tool_operation_tool_id_name_active_key" ON "tool_operation" USING btree ("tool_id","name") WHERE "tool_operation"."status" = 'active';--> statement-breakpoint
CREATE INDEX "tool_operation_workspace_id_tool_id_idx" ON "tool_operation" USING btree ("workspace_id","tool_id");--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_kind_check" CHECK ("connection"."kind" in ('files', 'notion', 'google_drive', 'mcp'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_tool_id_check" CHECK (("audit_entry"."type" like 'tool.%') = ("audit_entry"."tool_id" is not null));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked', 'access.requested', 'output_check.passed', 'output_check.flagged', 'output_check.failed', 'gate.released', 'gate.redone', 'gate.held', 'connection.removed', 'file.removed', 'tool.created', 'tool.token_replaced', 'tool.retired'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_subject_check" CHECK (case when "audit_entry"."type" in ('access.granted', 'access.revoked')
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" = 'access.requested'
        then "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" in ('connection.removed', 'file.removed') or "audit_entry"."type" like 'tool.%'
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null
        else "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null end);