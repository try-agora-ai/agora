CREATE TABLE "routine" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"instructions" text NOT NULL,
	"trigger_type" text NOT NULL,
	"cron" text,
	"timezone" text,
	"webhook_token_hash" text,
	"status" text NOT NULL,
	"paused_reason" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"resumed_at" timestamp with time zone,
	CONSTRAINT "routine_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "routine_trigger_type_check" CHECK ("routine"."trigger_type" in ('schedule', 'webhook')),
	CONSTRAINT "routine_trigger_shape_check" CHECK (("routine"."trigger_type" = 'schedule' and "routine"."cron" is not null and "routine"."timezone" is not null) or ("routine"."trigger_type" = 'webhook' and "routine"."cron" is null)),
	CONSTRAINT "routine_status_check" CHECK ("routine"."status" in ('active', 'paused', 'deleted')),
	CONSTRAINT "routine_paused_reason_check" CHECK (("routine"."status" = 'paused') = ("routine"."paused_reason" is not null) and ("routine"."paused_reason" is null or "routine"."paused_reason" in ('manual', 'failing'))),
	CONSTRAINT "routine_deleted_at_check" CHECK (("routine"."status" = 'deleted') = ("routine"."deleted_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "routine_firing" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"routine_id" uuid NOT NULL,
	"trigger" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"room_seq" bigint,
	"fired_by" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "routine_firing_trigger_check" CHECK ("routine_firing"."trigger" in ('schedule', 'webhook', 'manual')),
	CONSTRAINT "routine_firing_status_check" CHECK ("routine_firing"."status" in ('requested', 'refused')),
	CONSTRAINT "routine_firing_outcome_check" CHECK (("routine_firing"."status" = 'requested' and "routine_firing"."room_seq" is not null) or ("routine_firing"."status" = 'refused' and "routine_firing"."reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "routine" ADD CONSTRAINT "routine_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine" ADD CONSTRAINT "routine_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine" ADD CONSTRAINT "routine_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine" ADD CONSTRAINT "routine_created_by_fk" FOREIGN KEY ("workspace_id","created_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_firing" ADD CONSTRAINT "routine_firing_routine_fk" FOREIGN KEY ("workspace_id","routine_id") REFERENCES "public"."routine"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_webhook_token_hash_key" ON "routine" USING btree ("webhook_token_hash");--> statement-breakpoint
CREATE INDEX "routine_workspace_id_created_at_idx" ON "routine" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "routine_firing_routine_id_dedupe_key_key" ON "routine_firing" USING btree ("routine_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "routine_firing_routine_id_created_at_idx" ON "routine_firing" USING btree ("routine_id","created_at");