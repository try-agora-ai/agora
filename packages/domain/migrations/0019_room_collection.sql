CREATE TABLE "room_collection" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"linked_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"removed_by" uuid,
	"removed_at" timestamp with time zone,
	CONSTRAINT "room_collection_status_check" CHECK ("room_collection"."status" in ('active', 'removed')),
	CONSTRAINT "room_collection_removed_at_check" CHECK (("room_collection"."status" = 'removed') = ("room_collection"."removed_at" is not null)),
	CONSTRAINT "room_collection_removed_by_check" CHECK (("room_collection"."removed_at" is null) = ("room_collection"."removed_by" is null))
);
--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "room_collection" ADD CONSTRAINT "room_collection_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_collection" ADD CONSTRAINT "room_collection_collection_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_collection" ADD CONSTRAINT "room_collection_linked_by_fk" FOREIGN KEY ("workspace_id","linked_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_collection" ADD CONSTRAINT "room_collection_removed_by_fk" FOREIGN KEY ("workspace_id","removed_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_collection_room_id_collection_id_active_key" ON "room_collection" USING btree ("room_id","collection_id") WHERE "room_collection"."status" = 'active';--> statement-breakpoint
CREATE INDEX "room_collection_workspace_id_collection_id_idx" ON "room_collection" USING btree ("workspace_id","collection_id") WHERE "room_collection"."status" = 'active';--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed'));