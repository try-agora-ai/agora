CREATE TABLE "usage_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"source" text NOT NULL,
	"run_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"model" text NOT NULL,
	"input_tokens" bigint NOT NULL,
	"cache_read_tokens" bigint NOT NULL,
	"cache_write_tokens" bigint NOT NULL,
	"output_tokens" bigint NOT NULL,
	"reasoning_tokens" bigint NOT NULL,
	"cost_micro_usd" bigint NOT NULL,
	"price_version" text,
	"multiplier" numeric(4, 2) NOT NULL,
	"billing_path" text,
	"usage_known" boolean NOT NULL,
	"idempotency_key" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"call_index" integer NOT NULL,
	CONSTRAINT "usage_event_source_check" CHECK ("usage_event"."source" in ('run')),
	CONSTRAINT "usage_event_billing_path_check" CHECK ("usage_event"."billing_path" in ('api', 'subscription')),
	CONSTRAINT "usage_event_counts_check" CHECK ("usage_event"."input_tokens" >= 0 and "usage_event"."cache_read_tokens" >= 0 and "usage_event"."cache_write_tokens" >= 0 and "usage_event"."output_tokens" >= 0 and "usage_event"."reasoning_tokens" >= 0 and "usage_event"."cost_micro_usd" >= 0 and "usage_event"."call_index" >= 1)
);
--> statement-breakpoint
ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_requested_by_fk" FOREIGN KEY ("workspace_id","requested_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "usage_event_workspace_id_idempotency_key_key" ON "usage_event" USING btree ("workspace_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "usage_event_workspace_id_run_id_idx" ON "usage_event" USING btree ("workspace_id","run_id");--> statement-breakpoint
CREATE INDEX "usage_event_workspace_id_occurred_at_idx" ON "usage_event" USING btree ("workspace_id","occurred_at");--> statement-breakpoint
-- #1321 (ADR-0148): a usage event only grows the record: never changed or deleted, by any code path or by hand.
-- TRUNCATE, used only by the tests to empty their database, does not fire row triggers.
CREATE FUNCTION "usage_event_refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'usage_event only receives inserts: % refused', TG_OP USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "usage_event_append_only" BEFORE UPDATE OR DELETE ON "usage_event"
	FOR EACH ROW EXECUTE FUNCTION "usage_event_refuse_change"();
