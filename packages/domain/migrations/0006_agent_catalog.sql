CREATE TABLE "agent" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"current_version_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "agent_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "agent_status_check" CHECK ("agent"."status" in ('active', 'archived')),
	CONSTRAINT "agent_archived_at_check" CHECK (("agent"."status" = 'archived') = ("agent"."archived_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "agent_version" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"instructions" text NOT NULL,
	"model" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_version_agent_id_id_key" UNIQUE("agent_id","id"),
	CONSTRAINT "agent_version_number_check" CHECK ("agent_version"."number" > 0)
);
--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_created_by_fk" FOREIGN KEY ("workspace_id","created_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_current_version_fk" FOREIGN KEY ("id","current_version_id") REFERENCES "public"."agent_version"("agent_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "agent_version" ADD CONSTRAINT "agent_version_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_version" ADD CONSTRAINT "agent_version_created_by_fk" FOREIGN KEY ("workspace_id","created_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_workspace_id_name_active_key" ON "agent" USING btree ("workspace_id",lower("name")) WHERE "agent"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "agent_version_agent_id_number_key" ON "agent_version" USING btree ("agent_id","number");--> statement-breakpoint
-- An agent and its first version point at each other: agent_current_version_fk (DEFERRABLE INITIALLY DEFERRED above,
-- which Drizzle does not express) is checked at commit, after both rows are in.
-- #16: a version is never changed after it is written; a run records the exact one it used.
CREATE FUNCTION "agent_version_refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'agent_version only receives inserts: % refused', TG_OP USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "agent_version_insert_only" BEFORE UPDATE OR DELETE ON "agent_version"
	FOR EACH ROW EXECUTE FUNCTION "agent_version_refuse_change"();
