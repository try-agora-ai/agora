CREATE TABLE "message_reaction" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"message_seq" bigint NOT NULL,
	"user_id" uuid NOT NULL,
	"emoji" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "message_reaction_seq_check" CHECK ("message_reaction"."message_seq" > 0)
);
--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "message_reaction" ADD CONSTRAINT "message_reaction_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_reaction" ADD CONSTRAINT "message_reaction_person_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "message_reaction_person_message_key" ON "message_reaction" USING btree ("workspace_id","room_id","message_seq","user_id");--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'reaction.changed', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended', 'member.reinstated', 'approval.requested', 'approval.approved', 'approval.declined', 'approval.expired', 'action.finished', 'approval.cancelled', 'room.archived', 'room.restored', 'agent.suspended', 'agent.reinstated'));
--> statement-breakpoint
ALTER TABLE "message_reaction" ADD CONSTRAINT "message_reaction_message_fk" FOREIGN KEY ("room_id","message_seq") REFERENCES "public"."room_event"("room_id","seq") ON DELETE cascade ON UPDATE no action;