ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_subject_check";--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_subject_check" CHECK (case when "audit_entry"."type" in ('access.granted', 'access.revoked')
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" = 'access.requested'
        then ("audit_entry"."room_id" is null) <> ("audit_entry"."agent_id" is null) and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" = 'tool.account_withdrawn'
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is not null
        when "audit_entry"."type" in ('connection.removed', 'file.removed') or "audit_entry"."type" like 'tool.%'
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null
        else "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null end);--> statement-breakpoint
-- #756 (ADR-0082): in the reviewed SQL only, outside the Drizzle schema. An access request is of a Room's entry (#303)
-- or of an agent's knowledge, and only an access request names an agent.
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_agent_id_check" CHECK ("audit_entry"."agent_id" is null or "audit_entry"."type" = 'access.requested');
