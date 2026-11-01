DROP INDEX "room_collection_room_id_collection_id_active_key";--> statement-breakpoint
ALTER TABLE "room_collection" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
-- #754 (ADR-0082): in the reviewed SQL only, outside the Drizzle schema. Only an agent of the Room's own workspace
-- brings a Collection into it; `null` only on an admin's link, written before the knowledge moved to the agents.
ALTER TABLE "room_collection" ADD CONSTRAINT "room_collection_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- A Collection is in a Room once at a time for each agent that brought it, and once for an admin's link; adding twice
-- at the same time leaves one.
CREATE UNIQUE INDEX "room_collection_room_id_collection_id_agent_id_active_key" ON "room_collection" USING btree ("room_id","collection_id",coalesce("agent_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "room_collection"."status" = 'active';
