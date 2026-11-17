CREATE TABLE "call" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"started_by" uuid NOT NULL,
	"meeting_url" text NOT NULL,
	"platform" text NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"notes" jsonb,
	CONSTRAINT "call_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "call_platform_check" CHECK ("call"."platform" in ('google_meet')),
	CONSTRAINT "call_state_check" CHECK ("call"."state" in ('active', 'ended')),
	CONSTRAINT "call_ended_at_check" CHECK (("call"."state" = 'ended') = ("call"."ended_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "call_agent" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"call_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"bot_ref" text,
	"state" text NOT NULL,
	"gate" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "call_agent_call_id_agent_id_key" UNIQUE("call_id","agent_id"),
	CONSTRAINT "call_agent_state_check" CHECK ("call_agent"."state" in ('joining', 'waiting_room', 'in_call', 'left', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "call_invite" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"uid" text NOT NULL,
	"sequence" integer NOT NULL,
	"room_id" uuid NOT NULL,
	"call_id" uuid,
	"starts_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "call_invite_workspace_id_agent_id_uid_key" UNIQUE("workspace_id","agent_id","uid")
);
--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "call" ADD CONSTRAINT "call_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call" ADD CONSTRAINT "call_started_by_fk" FOREIGN KEY ("started_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_agent" ADD CONSTRAINT "call_agent_call_fk" FOREIGN KEY ("workspace_id","call_id") REFERENCES "public"."call"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_agent" ADD CONSTRAINT "call_agent_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_invite" ADD CONSTRAINT "call_invite_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_invite" ADD CONSTRAINT "call_invite_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_invite" ADD CONSTRAINT "call_invite_call_fk" FOREIGN KEY ("workspace_id","call_id") REFERENCES "public"."call"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "call_room_id_active_key" ON "call" USING btree ("room_id") WHERE "call"."state" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "call_agent_bot_ref_key" ON "call_agent" USING btree ("bot_ref");--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'reaction.changed', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended', 'member.reinstated', 'approval.requested', 'approval.approved', 'approval.declined', 'approval.expired', 'action.finished', 'approval.cancelled', 'room.archived', 'room.restored', 'agent.suspended', 'agent.reinstated', 'creation.proposed', 'creation.completed', 'creation.declined', 'memory.confirmed', 'memory.admitted', 'memory.contested', 'memory.conflicted', 'memory.superseded', 'memory.retracted', 'memory.erased', 'run.messages_read', 'call.started', 'call.utterance', 'call.ended'));