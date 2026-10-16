CREATE TABLE "run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"agent_version_id" uuid NOT NULL,
	"trigger_seq" bigint NOT NULL,
	"requested_by" uuid NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "run_status_check" CHECK ("run"."status" in ('queued', 'working', 'done')),
	CONSTRAINT "run_started_at_check" CHECK (("run"."status" = 'queued') = ("run"."started_at" is null)),
	CONSTRAINT "run_finished_at_check" CHECK (("run"."status" = 'done') = ("run"."finished_at" is not null)),
	CONSTRAINT "run_trigger_seq_check" CHECK ("run"."trigger_seq" > 0)
);
--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_agent_version_fk" FOREIGN KEY ("agent_id","agent_version_id") REFERENCES "public"."agent_version"("agent_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_requested_by_fk" FOREIGN KEY ("workspace_id","requested_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "run_room_id_trigger_seq_agent_id_key" ON "run" USING btree ("room_id","trigger_seq","agent_id");--> statement-breakpoint
CREATE INDEX "run_unfinished_created_at_idx" ON "run" USING btree ("created_at") WHERE "run"."status" in ('queued', 'working');