ALTER TABLE "room" ADD COLUMN "kind" text DEFAULT 'room' NOT NULL;--> statement-breakpoint
ALTER TABLE "room" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_kind_check" CHECK ("room"."kind" in ('room', 'personal'));--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_personal_not_default_check" CHECK (not ("room"."kind" = 'personal' and "room"."is_default"));--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_personal_not_archived_check" CHECK (not ("room"."kind" = 'personal' and "room"."archived_at" is not null));--> statement-breakpoint
ALTER TABLE "room" ADD CONSTRAINT "room_deleted_personal_check" CHECK ("room"."deleted_at" is null or "room"."kind" = 'personal');--> statement-breakpoint
-- ADR-0086: a personal conversation has one active member, its creator, as a plain member. ADR-0024 keeps removed
-- participations: a return to the workspace creates a new row (#798). This trigger checks inserts, and the next one
-- changes of role. Moving an existing row by changing user_id or room_id is not covered here: no code does it.
CREATE FUNCTION "room_member_personal_owner_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF EXISTS (
		SELECT 1 FROM "room"
		WHERE "id" = NEW."room_id" AND "kind" = 'personal'
			AND ("created_by" <> NEW."user_id" OR NEW."role" <> 'member'
				OR EXISTS (SELECT 1 FROM "room_member" WHERE "room_id" = NEW."room_id" AND "status" = 'active'))
	) THEN
		RAISE EXCEPTION 'a personal conversation has only its owner as a member'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'room_member_personal_owner_only';
	END IF;
	RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "room_member_personal_owner_only" BEFORE INSERT ON "room_member"
	FOR EACH ROW EXECUTE FUNCTION "room_member_personal_owner_only"();--> statement-breakpoint
-- ADR-0086: the owner's membership of a personal conversation keeps the role `member`.
CREATE FUNCTION "room_member_personal_role_kept"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NEW."role" <> 'member' AND EXISTS (SELECT 1 FROM "room" WHERE "id" = NEW."room_id" AND "kind" = 'personal') THEN
		RAISE EXCEPTION 'the owner of a personal conversation stays a member'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'room_member_personal_role_kept';
	END IF;
	RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "room_member_personal_role_kept" BEFORE UPDATE OF "role" ON "room_member"
	FOR EACH ROW EXECUTE FUNCTION "room_member_personal_role_kept"();--> statement-breakpoint
-- ADR-0086: no agent of a Room is put in a personal conversation.
CREATE FUNCTION "room_agent_not_personal"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF EXISTS (SELECT 1 FROM "room" WHERE "id" = NEW."room_id" AND "kind" = 'personal') THEN
		RAISE EXCEPTION 'a personal conversation has no agents of a Room'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'room_agent_not_personal';
	END IF;
	RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "room_agent_not_personal" BEFORE INSERT ON "room_agent"
	FOR EACH ROW EXECUTE FUNCTION "room_agent_not_personal"();--> statement-breakpoint
-- ADR-0086: a Room never becomes a personal conversation, nor the other way around.
CREATE FUNCTION "room_kind_kept"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'the kind of a Room is kept' USING ERRCODE = 'check_violation', CONSTRAINT = 'room_kind_kept';
END
$$;--> statement-breakpoint
CREATE TRIGGER "room_kind_kept" BEFORE UPDATE OF "kind" ON "room"
	FOR EACH ROW WHEN (OLD."kind" IS DISTINCT FROM NEW."kind") EXECUTE FUNCTION "room_kind_kept"();
