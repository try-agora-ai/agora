ALTER TABLE "room_member" DROP CONSTRAINT "room_member_status_check";--> statement-breakpoint
DROP INDEX "room_member_room_id_user_id_key";--> statement-breakpoint
ALTER TABLE "room_member" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "room_member_room_id_user_id_active_key" ON "room_member" USING btree ("room_id","user_id") WHERE "room_member"."status" = 'active';--> statement-breakpoint
ALTER TABLE "room_member" ADD CONSTRAINT "room_member_removed_at_check" CHECK (("room_member"."status" = 'removed') = ("room_member"."removed_at" is not null));--> statement-breakpoint
ALTER TABLE "room_member" ADD CONSTRAINT "room_member_status_check" CHECK ("room_member"."status" in ('active', 'removed'));