ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_subject_check";--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "room_member" DROP CONSTRAINT "room_member_status_check";--> statement-breakpoint
DROP INDEX "room_member_room_id_user_id_active_key";--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "event_id" uuid;--> statement-breakpoint
ALTER TABLE "room_member" ADD COLUMN "suspended_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_entry_workspace_id_event_id_collection_id_key" ON "audit_entry" USING btree ("workspace_id","event_id","collection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "room_member_room_id_user_id_active_key" ON "room_member" USING btree ("room_id","user_id") WHERE "room_member"."status" in ('active', 'suspended');--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_event_id_check" CHECK (("audit_entry"."type" = 'access.requested') = ("audit_entry"."event_id" is not null));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked', 'access.requested'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_subject_check" CHECK (case "audit_entry"."type"
        when 'owner.room_opened'
        then "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null
        when 'access.requested'
        then "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        else "audit_entry"."room_id" is null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null end);--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended'));--> statement-breakpoint
ALTER TABLE "room_member" ADD CONSTRAINT "room_member_suspended_at_check" CHECK (("room_member"."status" = 'suspended') = ("room_member"."suspended_at" is not null));--> statement-breakpoint
ALTER TABLE "room_member" ADD CONSTRAINT "room_member_status_check" CHECK ("room_member"."status" in ('active', 'suspended', 'removed'));