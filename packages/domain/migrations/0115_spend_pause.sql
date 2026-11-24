CREATE TABLE "spend_pause" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"spent_millicredits" bigint NOT NULL,
	"pool_millicredits" bigint NOT NULL,
	"released_at" timestamp with time zone,
	"released_by" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "spend_pause_released_check" CHECK (("spend_pause"."released_at" is null) = ("spend_pause"."released_by" is null)),
	CONSTRAINT "spend_pause_amounts_check" CHECK ("spend_pause"."spent_millicredits" >= 0 and "spend_pause"."pool_millicredits" > 0)
);
--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "call_agent" ADD COLUMN "entered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "spend_pause" ADD CONSTRAINT "spend_pause_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_pause" ADD CONSTRAINT "spend_pause_released_by_fk" FOREIGN KEY ("workspace_id","released_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "spend_pause_workspace_id_open_key" ON "spend_pause" USING btree ("workspace_id") WHERE "spend_pause"."released_at" is null;--> statement-breakpoint
CREATE INDEX "spend_pause_workspace_id_released_at_idx" ON "spend_pause" USING btree ("workspace_id","released_at");--> statement-breakpoint
CREATE INDEX "usage_debit_workspace_id_created_at_idx" ON "usage_debit" USING btree ("workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'reaction.changed', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended', 'member.reinstated', 'approval.requested', 'approval.approved', 'approval.declined', 'approval.expired', 'action.finished', 'approval.cancelled', 'room.archived', 'room.restored', 'agent.suspended', 'agent.reinstated', 'creation.proposed', 'creation.completed', 'creation.declined', 'memory.confirmed', 'memory.admitted', 'memory.contested', 'memory.conflicted', 'memory.superseded', 'memory.retracted', 'memory.erased', 'run.messages_read', 'call.started', 'call.utterance', 'call.ended', 'call.transcription_paused', 'call.nothing_to_summarize', 'call.out_of_credits', 'call.agents_idle'));