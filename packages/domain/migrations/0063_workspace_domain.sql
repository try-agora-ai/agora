CREATE TABLE "workspace_domain" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"token" text NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"verified_at" timestamp with time zone,
	"status" text NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "workspace_domain_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "workspace_domain_status_check" CHECK ("workspace_domain"."status" in ('active', 'removed')),
	CONSTRAINT "workspace_domain_removed_at_check" CHECK (("workspace_domain"."status" = 'removed') = ("workspace_domain"."removed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_subject_check";--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "domain" text;--> statement-breakpoint
ALTER TABLE "workspace_domain" ADD CONSTRAINT "workspace_domain_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_domain" ADD CONSTRAINT "workspace_domain_added_by_fk" FOREIGN KEY ("workspace_id","added_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_domain_workspace_id_domain_active_key" ON "workspace_domain" USING btree ("workspace_id","domain") WHERE "workspace_domain"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_domain_domain_verified_key" ON "workspace_domain" USING btree ("domain") WHERE "workspace_domain"."status" = 'active' and "workspace_domain"."verified_at" is not null;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_domain_check" CHECK (("audit_entry"."type" like 'domain.%') = ("audit_entry"."domain" is not null));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked', 'access.requested', 'output_check.passed', 'output_check.flagged', 'output_check.failed', 'gate.released', 'gate.redone', 'gate.held', 'connection.removed', 'file.removed', 'tool.created', 'tool.token_replaced', 'tool.retired', 'tool.account_connected', 'tool.account_disconnected', 'tool.account_withdrawn', 'approval.approved', 'approval.declined', 'run.stopped', 'domain.added', 'domain.verified', 'domain.removed'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_subject_check" CHECK (case when "audit_entry"."type" in ('access.granted', 'access.revoked')
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" = 'access.requested'
        then ("audit_entry"."room_id" is not null or "audit_entry"."agent_id" is not null) and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" = 'tool.account_withdrawn'
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" in ('connection.removed', 'file.removed') or "audit_entry"."type" like 'tool.%' or "audit_entry"."type" like 'domain.%'
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null
        else "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null end);