ALTER TABLE "room" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "room_workspace_id_default_key" ON "room" USING btree ("workspace_id") WHERE "room"."is_default";--> statement-breakpoint
-- #115: the default Room of a workspace cannot be deleted, nor stop being the default. No product code deletes a
-- Room (ADR-0024); this holds for any path that touches the row, SQL by hand included. The exception is deleting
-- the workspace itself, whose Rooms go with it.
CREATE FUNCTION "room_keep_default"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'UPDATE' THEN
		IF NEW."is_default" THEN
			RETURN NEW;
		END IF;
	ELSIF NOT EXISTS (SELECT 1 FROM "workspace" WHERE "id" = OLD."workspace_id") THEN
		RETURN OLD;
	END IF;
	RAISE EXCEPTION 'the default Room of a workspace is kept'
		USING ERRCODE = 'check_violation', CONSTRAINT = 'room_default_kept';
END
$$;--> statement-breakpoint
CREATE TRIGGER "room_keep_default" BEFORE UPDATE OF "is_default" OR DELETE ON "room"
	FOR EACH ROW WHEN (OLD."is_default") EXECUTE FUNCTION "room_keep_default"();
