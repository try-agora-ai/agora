-- The unique key first: the foreign key below needs it (drizzle-kit writes them the other way round).
ALTER TABLE "connection" ADD CONSTRAINT "connection_workspace_id_id_key" UNIQUE("workspace_id","id");--> statement-breakpoint
ALTER TABLE "oauth_state" ADD COLUMN "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "oauth_state" ADD CONSTRAINT "oauth_state_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","id") ON DELETE no action ON UPDATE no action;
