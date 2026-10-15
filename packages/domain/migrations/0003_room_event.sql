CREATE TABLE "room_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"author_type" text NOT NULL,
	"author_id" uuid,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "room_event_seq_check" CHECK ("room_event"."seq" > 0),
	CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'agent.added', 'agent.removed', 'run.state_changed')),
	CONSTRAINT "room_event_author_type_check" CHECK ("room_event"."author_type" in ('user', 'agent', 'system')),
	CONSTRAINT "room_event_author_id_check" CHECK (("room_event"."author_type" = 'system') = ("room_event"."author_id" is null))
);
--> statement-breakpoint
ALTER TABLE "room" ADD COLUMN "last_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_event_room_id_seq_key" ON "room_event" USING btree ("room_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "room_event_room_id_event_id_key" ON "room_event" USING btree ("room_id","event_id");--> statement-breakpoint
-- The log of the Room only grows (ADR-0010): an event is never changed or deleted, by any code path or by hand.
-- TRUNCATE, used only by the tests to empty their database, does not fire row triggers.
CREATE FUNCTION "room_event_refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'room_event only receives inserts: % refused', TG_OP USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "room_event_append_only" BEFORE UPDATE OR DELETE ON "room_event"
	FOR EACH ROW EXECUTE FUNCTION "room_event_refuse_change"();
