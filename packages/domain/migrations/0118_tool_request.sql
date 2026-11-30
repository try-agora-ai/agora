CREATE TABLE "tool_request" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"reason" text NOT NULL,
	"room_seq" integer,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	CONSTRAINT "tool_request_status_check" CHECK ("tool_request"."status" in ('pending', 'accepted', 'declined')),
	CONSTRAINT "tool_request_decided_at_check" CHECK (("tool_request"."status" = 'pending') = ("tool_request"."decided_at" is null)),
	CONSTRAINT "tool_request_decided_by_check" CHECK (("tool_request"."decided_at" is null) = ("tool_request"."decided_by" is null))
);
--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "tool_request" ADD CONSTRAINT "tool_request_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_request" ADD CONSTRAINT "tool_request_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_request" ADD CONSTRAINT "tool_request_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_request" ADD CONSTRAINT "tool_request_requested_by_fk" FOREIGN KEY ("workspace_id","requested_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_request" ADD CONSTRAINT "tool_request_decided_by_fk" FOREIGN KEY ("workspace_id","decided_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tool_request_pending_key" ON "tool_request" USING btree ("workspace_id","agent_id","tool_id") WHERE "tool_request"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "tool_request_workspace_id_room_id_idx" ON "tool_request" USING btree ("workspace_id","room_id");--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'reaction.changed', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended', 'member.reinstated', 'approval.requested', 'approval.approved', 'approval.declined', 'approval.expired', 'action.finished', 'approval.cancelled', 'room.archived', 'room.restored', 'agent.suspended', 'agent.reinstated', 'creation.proposed', 'creation.completed', 'creation.declined', 'memory.confirmed', 'memory.admitted', 'memory.contested', 'memory.conflicted', 'memory.superseded', 'memory.retracted', 'memory.erased', 'run.messages_read', 'call.started', 'call.utterance', 'call.ended', 'call.transcription_paused', 'call.nothing_to_summarize', 'call.out_of_credits', 'call.agents_idle', 'tool_request.created', 'tool_request.accepted', 'tool_request.declined'));