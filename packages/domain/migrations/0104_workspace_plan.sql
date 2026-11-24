CREATE TABLE "workspace_plan" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"plan" text NOT NULL,
	"status" text NOT NULL,
	"cycle_started_at" timestamp with time zone NOT NULL,
	"cycle_ends_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "workspace_plan_plan_check" CHECK ("workspace_plan"."plan" in ('trial', 'starter', 'growth', 'scale', 'enterprise', 'internal')),
	CONSTRAINT "workspace_plan_status_check" CHECK ("workspace_plan"."status" in ('trial', 'active', 'past_due', 'held', 'canceled')),
	CONSTRAINT "workspace_plan_cycle_check" CHECK ("workspace_plan"."cycle_ends_at" > "workspace_plan"."cycle_started_at")
);
--> statement-breakpoint
CREATE TABLE "workspace_plan_change" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"previous_plan" text,
	"plan" text NOT NULL,
	"status" text NOT NULL,
	"cycle_started_at" timestamp with time zone NOT NULL,
	"cycle_ends_at" timestamp with time zone NOT NULL,
	"changed_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "workspace_plan_change_plan_check" CHECK ("workspace_plan_change"."plan" in ('trial', 'starter', 'growth', 'scale', 'enterprise', 'internal')),
	CONSTRAINT "workspace_plan_change_status_check" CHECK ("workspace_plan_change"."status" in ('trial', 'active', 'past_due', 'held', 'canceled'))
);
--> statement-breakpoint
ALTER TABLE "workspace_plan" ADD CONSTRAINT "workspace_plan_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_plan_change" ADD CONSTRAINT "workspace_plan_change_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_plan_workspace_id_key" ON "workspace_plan" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "workspace_plan_change_workspace_id_created_at_idx" ON "workspace_plan_change" USING btree ("workspace_id","created_at");--> statement-breakpoint
-- ADR-0149: the history of a workspace's plan only grows; a change is another row. TRUNCATE, used only by the tests to
-- empty their database, does not fire row triggers.
CREATE FUNCTION "workspace_plan_change_refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION '% only receives inserts: % refused', TG_TABLE_NAME, TG_OP USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "workspace_plan_change_append_only" BEFORE UPDATE OR DELETE ON "workspace_plan_change"
	FOR EACH ROW EXECUTE FUNCTION "workspace_plan_change_refuse_change"();
