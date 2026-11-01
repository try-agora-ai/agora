CREATE TABLE "agent_version_collection" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"agent_version_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_version_collection" ADD CONSTRAINT "agent_version_collection_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_version_collection" ADD CONSTRAINT "agent_version_collection_version_fk" FOREIGN KEY ("agent_id","agent_version_id") REFERENCES "public"."agent_version"("agent_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_version_collection" ADD CONSTRAINT "agent_version_collection_collection_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- #753: each Collection once per version. In the reviewed SQL only, beside the trigger: the Drizzle schema leaves it out.
CREATE UNIQUE INDEX "agent_version_collection_agent_version_id_collection_id_key" ON "agent_version_collection" USING btree ("agent_version_id","collection_id");--> statement-breakpoint
-- #753 (ADR-0082): the Collections of a version are part of it, as its Tools: insert only, as agent_version.
CREATE FUNCTION "agent_version_collection_refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'agent_version_collection only receives inserts: % refused', TG_OP USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "agent_version_collection_insert_only" BEFORE UPDATE OR DELETE ON "agent_version_collection"
	FOR EACH ROW EXECUTE FUNCTION "agent_version_collection_refuse_change"();
