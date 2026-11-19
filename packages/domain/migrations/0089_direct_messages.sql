ALTER TABLE "room" DROP CONSTRAINT "room_kind_check";--> statement-breakpoint
ALTER TABLE "room" ADD COLUMN "direct_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "room_workspace_id_direct_key_key" ON "room" USING btree ("workspace_id","direct_key");--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_direct_key_check" CHECK (("room"."kind" = 'direct') = ("room"."direct_key" is not null));--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_direct_not_default_check" CHECK (not ("room"."kind" = 'direct' and "room"."is_default"));--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_direct_not_archived_check" CHECK (not ("room"."kind" = 'direct' and "room"."archived_at" is not null));--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_kind_check" CHECK ("room"."kind" in ('room', 'personal', 'direct'));--> statement-breakpoint
-- ADR-0135: a direct message's people are its pair, and only them. Written by hand: Drizzle describes no trigger. A live
-- participation that is written, or moved to another Room, person or state, must be one of the two people of the Room's
-- `direct_key`. It takes no lock: the pair is written with the Room and never changes, and a reading's mark
-- (`last_read_seq`) does not fire it, so it adds nothing to the order of locks of a reading or of a removal (ADR-0026).
CREATE FUNCTION "room_member_direct_pair_only"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
	pair text;
BEGIN
	SELECT "direct_key" INTO pair FROM "room" WHERE "id" = NEW."room_id" AND "kind" = 'direct';
	IF NOT FOUND THEN
		RETURN NEW;
	END IF;
	IF NEW."user_id"::text NOT IN (split_part(pair, ':', 1), split_part(pair, ':', 2)) THEN
		RAISE EXCEPTION 'a direct message has only its two people'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'room_member_direct_pair';
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "room_member_direct_pair_only" AFTER INSERT OR UPDATE OF "room_id", "user_id", "status" ON "room_member"
	FOR EACH ROW WHEN (NEW."status" IN ('active', 'suspended')) EXECUTE FUNCTION "room_member_direct_pair_only"();
