ALTER TABLE "room_member" DROP CONSTRAINT "room_member_status_check";--> statement-breakpoint
DROP INDEX "workspace_member_user_id_key";--> statement-breakpoint
DROP INDEX "room_member_room_id_user_id_key";--> statement-breakpoint
ALTER TABLE "workspace_member" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "room_member" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_member_user_id_key" ON "workspace_member" USING btree ("user_id") WHERE "workspace_member"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "room_member_room_id_user_id_key" ON "room_member" USING btree ("room_id","user_id") WHERE "room_member"."status" = 'active';--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_status_check" CHECK ("workspace_member"."status" in ('active', 'removed'));--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_removed_at_check" CHECK (("workspace_member"."status" = 'removed') = ("workspace_member"."removed_at" is not null));--> statement-breakpoint
ALTER TABLE "room_member" ADD CONSTRAINT "room_member_removed_at_check" CHECK (("room_member"."status" = 'removed') = ("room_member"."removed_at" is not null));--> statement-breakpoint
ALTER TABLE "room_member" ADD CONSTRAINT "room_member_status_check" CHECK ("room_member"."status" in ('active', 'removed'));--> statement-breakpoint
-- ADR-0024, with soft delete: removing an Owner is now an update of "status", and a removed Owner is no Owner.
-- The rest is as in 0004: lock the workspace row, so two simultaneous changes take turns.
CREATE OR REPLACE FUNCTION "workspace_member_keep_an_owner"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	PERFORM 1 FROM "workspace" WHERE "id" = OLD."workspace_id" FOR NO KEY UPDATE;
	-- The workspace itself is being deleted: its members go with it.
	IF NOT FOUND THEN
		RETURN NULL;
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM "workspace_member"
		WHERE "workspace_id" = OLD."workspace_id" AND "role" = 'owner' AND "status" = 'active'
	) THEN
		RAISE EXCEPTION 'the workspace needs at least one Owner'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'workspace_member_last_owner';
	END IF;
	RETURN NULL;
END
$$;--> statement-breakpoint
DROP TRIGGER "workspace_member_keep_an_owner" ON "workspace_member";--> statement-breakpoint
CREATE TRIGGER "workspace_member_keep_an_owner" AFTER UPDATE OF "role", "status" OR DELETE ON "workspace_member"
	FOR EACH ROW WHEN (OLD."role" = 'owner' AND OLD."status" = 'active') EXECUTE FUNCTION "workspace_member_keep_an_owner"();
