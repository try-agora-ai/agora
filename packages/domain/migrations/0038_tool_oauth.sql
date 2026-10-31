ALTER TABLE "oauth_state" DROP CONSTRAINT "oauth_state_provider_check";--> statement-breakpoint
ALTER TABLE "oauth_state" ADD COLUMN "tool_id" uuid;--> statement-breakpoint
ALTER TABLE "oauth_state" ADD COLUMN "pending_tool" jsonb;--> statement-breakpoint
ALTER TABLE "tool" ADD COLUMN "auth_method" text DEFAULT 'api_key' NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_state" ADD CONSTRAINT "oauth_state_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_state" ADD CONSTRAINT "oauth_state_tool_check" CHECK (case when "oauth_state"."provider" = 'mcp' then ("oauth_state"."tool_id" is null) <> ("oauth_state"."pending_tool" is null) else "oauth_state"."tool_id" is null and "oauth_state"."pending_tool" is null end);--> statement-breakpoint
ALTER TABLE "oauth_state" ADD CONSTRAINT "oauth_state_provider_check" CHECK ("oauth_state"."provider" in ('notion', 'google_drive', 'mcp'));--> statement-breakpoint
ALTER TABLE "tool" ADD CONSTRAINT "tool_auth_method_check" CHECK ("tool"."auth_method" in ('api_key', 'oauth'));