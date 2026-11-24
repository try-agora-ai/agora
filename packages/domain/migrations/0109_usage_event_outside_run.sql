ALTER TABLE "usage_event" DROP CONSTRAINT "usage_event_source_check";--> statement-breakpoint
ALTER TABLE "usage_debit" ALTER COLUMN "run_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ALTER COLUMN "run_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ALTER COLUMN "agent_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ALTER COLUMN "room_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ALTER COLUMN "requested_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ALTER COLUMN "call_index" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_run_shape_check" CHECK ("usage_event"."source" <> 'run' or ("usage_event"."run_id" is not null and "usage_event"."agent_id" is not null and "usage_event"."room_id" is not null and "usage_event"."requested_by" is not null and "usage_event"."call_index" is not null));--> statement-breakpoint
ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_source_check" CHECK ("usage_event"."source" in ('run', 'memory', 'turn_judge', 'call_notes', 'output_checker', 'assist'));