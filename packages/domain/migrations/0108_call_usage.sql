ALTER TABLE "usage_event" DROP CONSTRAINT "usage_event_source_check";--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "usage_debit" ALTER COLUMN "run_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ALTER COLUMN "run_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ALTER COLUMN "agent_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ALTER COLUMN "room_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ALTER COLUMN "requested_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ALTER COLUMN "call_index" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "call_id" uuid;--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "quantity_ms" bigint;--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "window_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "call" ADD COLUMN "credits_out_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "usage_event_workspace_id_call_id_idx" ON "usage_event" USING btree ("workspace_id","call_id");--> statement-breakpoint
ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_run_shape_check" CHECK ("usage_event"."source" <> 'run' or ("usage_event"."run_id" is not null and "usage_event"."agent_id" is not null and "usage_event"."room_id" is not null and "usage_event"."requested_by" is not null and "usage_event"."call_index" is not null));--> statement-breakpoint
ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_call_shape_check" CHECK (("usage_event"."source" in ('call_transcription', 'call_voice', 'call_session', 'meeting')) = ("usage_event"."call_id" is not null and "usage_event"."window_start" is not null and "usage_event"."quantity_ms" is not null and "usage_event"."quantity_ms" >= 0));--> statement-breakpoint
ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_source_check" CHECK ("usage_event"."source" in ('run', 'call_transcription', 'call_voice', 'call_session', 'meeting'));--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'reaction.changed', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended', 'member.reinstated', 'approval.requested', 'approval.approved', 'approval.declined', 'approval.expired', 'action.finished', 'approval.cancelled', 'room.archived', 'room.restored', 'agent.suspended', 'agent.reinstated', 'creation.proposed', 'creation.completed', 'creation.declined', 'memory.confirmed', 'memory.admitted', 'memory.contested', 'memory.conflicted', 'memory.superseded', 'memory.retracted', 'memory.erased', 'run.messages_read', 'call.started', 'call.utterance', 'call.ended', 'call.transcription_paused', 'call.nothing_to_summarize', 'call.out_of_credits'));