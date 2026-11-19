ALTER TABLE "room" DROP CONSTRAINT "room_kind_check";--> statement-breakpoint
ALTER TABLE "room" ADD COLUMN "direct_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "room_workspace_id_direct_key_key" ON "room" USING btree ("workspace_id","direct_key");--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_direct_key_check" CHECK (("room"."kind" = 'direct') = ("room"."direct_key" is not null));--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_direct_not_default_check" CHECK (not ("room"."kind" = 'direct' and "room"."is_default"));--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_direct_not_archived_check" CHECK (not ("room"."kind" = 'direct' and "room"."archived_at" is not null));--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_kind_check" CHECK ("room"."kind" in ('room', 'personal', 'direct'));--> statement-breakpoint
-- ADR-0135: a direct message has two people and never a third. Written by hand: Drizzle describes no trigger. The Room
-- row is held first, so two entries at once are counted one after the other.
CREATE FUNCTION "room_member_direct_pair_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	PERFORM 1 FROM "room" WHERE "id" = NEW."room_id" AND "kind" = 'direct' FOR NO KEY UPDATE;
	IF NOT FOUND THEN
		RETURN NEW;
	END IF;
	IF (
		SELECT count(DISTINCT "user_id") FROM "room_member"
		WHERE "room_id" = NEW."room_id" AND "status" IN ('active', 'suspended')
	) > 2 THEN
		RAISE EXCEPTION 'a direct message has two people'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'room_member_direct_pair';
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "room_member_direct_pair_only" AFTER INSERT OR UPDATE OF "status" ON "room_member"
	DEFERRABLE INITIALLY IMMEDIATE
	FOR EACH ROW WHEN (NEW."status" IN ('active', 'suspended')) EXECUTE FUNCTION "room_member_direct_pair_only"();
