ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_subject_check";--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "event_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_entry_workspace_id_event_id_collection_id_key" ON "audit_entry" USING btree ("workspace_id","event_id","collection_id");--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_event_id_check" CHECK (("audit_entry"."type" = 'access.requested') = ("audit_entry"."event_id" is not null));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked', 'access.requested'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_subject_check" CHECK (case "audit_entry"."type"
        when 'owner.room_opened'
        then "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null
        when 'access.requested'
        then "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        else "audit_entry"."room_id" is null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null end);