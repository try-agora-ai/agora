CREATE TABLE "agent_version_skill" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"agent_version_id" uuid NOT NULL,
	"skill_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"current_version_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "skill_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "skill_status_check" CHECK ("skill"."status" in ('active', 'archived')),
	CONSTRAINT "skill_archived_at_check" CHECK (("skill"."status" = 'archived') = ("skill"."archived_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "skill_version" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"skill_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"when_to_use" text NOT NULL,
	"instructions" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "skill_version_skill_id_id_key" UNIQUE("skill_id","id"),
	CONSTRAINT "skill_version_number_check" CHECK ("skill_version"."number" > 0)
);
--> statement-breakpoint
CREATE TABLE "skill_version_collection" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"skill_id" uuid NOT NULL,
	"skill_version_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_version_tool" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"skill_id" uuid NOT NULL,
	"skill_version_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_version_skill" ADD CONSTRAINT "agent_version_skill_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_version_skill" ADD CONSTRAINT "agent_version_skill_version_fk" FOREIGN KEY ("agent_id","agent_version_id") REFERENCES "public"."agent_version"("agent_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_version_skill" ADD CONSTRAINT "agent_version_skill_skill_fk" FOREIGN KEY ("workspace_id","skill_id") REFERENCES "public"."skill"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_created_by_fk" FOREIGN KEY ("workspace_id","created_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_current_version_fk" FOREIGN KEY ("id","current_version_id") REFERENCES "public"."skill_version"("skill_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "skill_version" ADD CONSTRAINT "skill_version_skill_fk" FOREIGN KEY ("workspace_id","skill_id") REFERENCES "public"."skill"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_version" ADD CONSTRAINT "skill_version_created_by_fk" FOREIGN KEY ("workspace_id","created_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_version_collection" ADD CONSTRAINT "skill_version_collection_skill_fk" FOREIGN KEY ("workspace_id","skill_id") REFERENCES "public"."skill"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_version_collection" ADD CONSTRAINT "skill_version_collection_version_fk" FOREIGN KEY ("skill_id","skill_version_id") REFERENCES "public"."skill_version"("skill_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_version_collection" ADD CONSTRAINT "skill_version_collection_collection_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_version_tool" ADD CONSTRAINT "skill_version_tool_skill_fk" FOREIGN KEY ("workspace_id","skill_id") REFERENCES "public"."skill"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_version_tool" ADD CONSTRAINT "skill_version_tool_version_fk" FOREIGN KEY ("skill_id","skill_version_id") REFERENCES "public"."skill_version"("skill_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_version_tool" ADD CONSTRAINT "skill_version_tool_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_version_skill_agent_version_id_skill_id_key" ON "agent_version_skill" USING btree ("agent_version_id","skill_id");--> statement-breakpoint
CREATE INDEX "agent_version_skill_workspace_id_skill_id_idx" ON "agent_version_skill" USING btree ("workspace_id","skill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_workspace_id_name_active_key" ON "skill" USING btree ("workspace_id",lower("name")) WHERE "skill"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "skill_version_skill_id_number_key" ON "skill_version" USING btree ("skill_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_version_collection_version_id_collection_id_key" ON "skill_version_collection" USING btree ("skill_version_id","collection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_version_tool_version_id_tool_id_key" ON "skill_version_tool" USING btree ("skill_version_id","tool_id");--> statement-breakpoint
-- A Skill and its first version point at each other: skill_current_version_fk (DEFERRABLE INITIALLY DEFERRED above,
-- which Drizzle does not express) is checked at commit, after both rows are in.
-- #644: a Skill version, its Collections and Tools, and the Skills of an agent version are never changed after they
-- are written, as agent_version and agent_version_tool.
CREATE FUNCTION "skill_refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION '% only receives inserts: % refused', TG_TABLE_NAME, TG_OP USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "skill_version_insert_only" BEFORE UPDATE OR DELETE ON "skill_version"
	FOR EACH ROW EXECUTE FUNCTION "skill_refuse_change"();--> statement-breakpoint
CREATE TRIGGER "skill_version_collection_insert_only" BEFORE UPDATE OR DELETE ON "skill_version_collection"
	FOR EACH ROW EXECUTE FUNCTION "skill_refuse_change"();--> statement-breakpoint
CREATE TRIGGER "skill_version_tool_insert_only" BEFORE UPDATE OR DELETE ON "skill_version_tool"
	FOR EACH ROW EXECUTE FUNCTION "skill_refuse_change"();--> statement-breakpoint
CREATE TRIGGER "agent_version_skill_insert_only" BEFORE UPDATE OR DELETE ON "agent_version_skill"
	FOR EACH ROW EXECUTE FUNCTION "skill_refuse_change"();
