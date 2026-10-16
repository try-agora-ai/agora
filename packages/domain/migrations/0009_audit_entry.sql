CREATE TABLE "audit_entry" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"type" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened'))
);
--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_workspace_member_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_entry_workspace_id_created_at_idx" ON "audit_entry" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_entry_workspace_id_actor_id_room_id_created_at_idx" ON "audit_entry" USING btree ("workspace_id","actor_id","room_id","created_at");--> statement-breakpoint
-- The log of audit only grows (#21, glossary): an entry is never changed or deleted, by any code path or by hand.
-- TRUNCATE, used only by the tests to empty their database, does not fire row triggers.
CREATE FUNCTION "audit_entry_refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'audit_entry only receives inserts: % refused', TG_OP USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "audit_entry_append_only" BEFORE UPDATE OR DELETE ON "audit_entry"
	FOR EACH ROW EXECUTE FUNCTION "audit_entry_refuse_change"();
