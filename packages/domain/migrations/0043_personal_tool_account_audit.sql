ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_subject_check";--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked', 'access.requested', 'output_check.passed', 'output_check.flagged', 'output_check.failed', 'gate.released', 'gate.redone', 'gate.held', 'connection.removed', 'file.removed', 'tool.created', 'tool.token_replaced', 'tool.retired', 'tool.account_connected', 'tool.account_disconnected', 'tool.account_withdrawn', 'approval.approved', 'approval.declined', 'run.stopped'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_subject_check" CHECK (case when "audit_entry"."type" in ('access.granted', 'access.revoked')
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" = 'access.requested'
        then "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" = 'tool.account_withdrawn'
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" in ('connection.removed', 'file.removed') or "audit_entry"."type" like 'tool.%'
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null
        else "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null end);