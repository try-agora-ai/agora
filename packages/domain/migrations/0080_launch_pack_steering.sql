CREATE TABLE "run_steer" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"message_seq" bigint NOT NULL,
	"requested_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"read_at" timestamp with time zone,
	"fallback_run_id" uuid,
	CONSTRAINT "run_steer_message_seq_check" CHECK ("run_steer"."message_seq" > 0),
	CONSTRAINT "run_steer_read_or_fallback_check" CHECK ("run_steer"."read_at" is null or "run_steer"."fallback_run_id" is null)
);
--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "run_steer" ADD CONSTRAINT "run_steer_run_fk" FOREIGN KEY ("workspace_id","run_id") REFERENCES "public"."run"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_steer" ADD CONSTRAINT "run_steer_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_steer" ADD CONSTRAINT "run_steer_requested_by_fk" FOREIGN KEY ("workspace_id","requested_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_steer" ADD CONSTRAINT "run_steer_fallback_run_fk" FOREIGN KEY ("workspace_id","fallback_run_id") REFERENCES "public"."run"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "run_steer_run_id_message_seq_key" ON "run_steer" USING btree ("run_id","message_seq");--> statement-breakpoint
CREATE INDEX "run_steer_room_id_message_seq_idx" ON "run_steer" USING btree ("room_id","message_seq");--> statement-breakpoint
CREATE INDEX "run_steer_unread_run_id_idx" ON "run_steer" USING btree ("run_id") WHERE "run_steer"."read_at" is null and "run_steer"."fallback_run_id" is null;--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'reaction.changed', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended', 'member.reinstated', 'approval.requested', 'approval.approved', 'approval.declined', 'approval.expired', 'action.finished', 'approval.cancelled', 'room.archived', 'room.restored', 'agent.suspended', 'agent.reinstated', 'creation.proposed', 'creation.completed', 'creation.declined', 'memory.confirmed', 'memory.admitted', 'memory.contested', 'memory.conflicted', 'memory.superseded', 'memory.retracted', 'memory.erased', 'run.messages_read'));