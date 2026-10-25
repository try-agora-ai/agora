CREATE TABLE "agent_version_tool" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"agent_version_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "needs_reconnecting_grant" bigint;--> statement-breakpoint
ALTER TABLE "agent_version_tool" ADD CONSTRAINT "agent_version_tool_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_version_tool" ADD CONSTRAINT "agent_version_tool_version_fk" FOREIGN KEY ("agent_id","agent_version_id") REFERENCES "public"."agent_version"("agent_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_version_tool" ADD CONSTRAINT "agent_version_tool_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_version_tool_agent_version_id_tool_id_key" ON "agent_version_tool" USING btree ("agent_version_id","tool_id");--> statement-breakpoint
-- #384: the Tools of a version are part of it, as its instructions and model: insert only, as agent_version.
CREATE FUNCTION "agent_version_tool_refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'agent_version_tool only receives inserts: % refused', TG_OP USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "agent_version_tool_insert_only" BEFORE UPDATE OR DELETE ON "agent_version_tool"
	FOR EACH ROW EXECUTE FUNCTION "agent_version_tool_refuse_change"();
