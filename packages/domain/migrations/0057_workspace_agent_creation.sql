-- #948: workspaces that existed keep "Owners only" (the per-person permission, as before); new ones start with Everyone.
ALTER TABLE "workspace" ADD COLUMN "agent_creation" text DEFAULT 'owners' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace" ALTER COLUMN "agent_creation" SET DEFAULT 'everyone';--> statement-breakpoint
ALTER TABLE "workspace" ADD CONSTRAINT "workspace_agent_creation_check" CHECK ("workspace"."agent_creation" in ('everyone', 'owners'));
