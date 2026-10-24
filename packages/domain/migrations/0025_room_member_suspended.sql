ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "room_member" DROP CONSTRAINT "room_member_status_check";--> statement-breakpoint
DROP INDEX "room_member_room_id_user_id_active_key";--> statement-breakpoint
ALTER TABLE "room_member" ADD COLUMN "suspended_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "room_member_room_id_user_id_active_key" ON "room_member" USING btree ("room_id","user_id") WHERE "room_member"."status" in ('active', 'suspended');--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended', 'member.reinstated'));--> statement-breakpoint
ALTER TABLE "room_member" ADD CONSTRAINT "room_member_suspended_at_check" CHECK (("room_member"."status" = 'suspended') = ("room_member"."suspended_at" is not null));--> statement-breakpoint
ALTER TABLE "room_member" ADD CONSTRAINT "room_member_status_check" CHECK ("room_member"."status" in ('active', 'suspended', 'removed'));