ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_subject_check";--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "file_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_entry_workspace_id_connection_id_removed_key" ON "audit_entry" USING btree ("workspace_id","connection_id") WHERE "audit_entry"."type" = 'connection.removed';--> statement-breakpoint
CREATE UNIQUE INDEX "audit_entry_workspace_id_file_id_removed_key" ON "audit_entry" USING btree ("workspace_id","file_id") WHERE "audit_entry"."type" = 'file.removed';--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_connection_id_check" CHECK (("audit_entry"."type" = 'connection.removed') = ("audit_entry"."connection_id" is not null));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_file_id_check" CHECK (("audit_entry"."type" = 'file.removed') = ("audit_entry"."file_id" is not null));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked', 'access.requested', 'output_check.passed', 'output_check.flagged', 'output_check.failed', 'gate.released', 'gate.redone', 'gate.held', 'connection.removed', 'file.removed'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_subject_check" CHECK (case when "audit_entry"."type" in ('access.granted', 'access.revoked')
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" = 'access.requested'
        then "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" in ('connection.removed', 'file.removed')
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null
        else "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null end);