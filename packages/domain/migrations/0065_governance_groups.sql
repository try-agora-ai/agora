CREATE TABLE "governance_group" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"group_id" uuid NOT NULL,
	"chosen_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "governance_group_subject_check" CHECK ("governance_group"."subject" in ('agents', 'skills')),
	CONSTRAINT "governance_group_status_check" CHECK ("governance_group"."status" in ('active', 'removed')),
	CONSTRAINT "governance_group_removed_at_check" CHECK (("governance_group"."status" = 'removed') = ("governance_group"."removed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "workspace" DROP CONSTRAINT "workspace_agent_creation_check";--> statement-breakpoint
-- #996: workspaces that existed keep "Owners only" for Skills, as before (#644); new ones start with Everyone.
ALTER TABLE "workspace" ADD COLUMN "skill_creation" text DEFAULT 'owners' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace" ALTER COLUMN "skill_creation" SET DEFAULT 'everyone';--> statement-breakpoint
ALTER TABLE "governance_group" ADD CONSTRAINT "governance_group_group_fk" FOREIGN KEY ("workspace_id","group_id") REFERENCES "public"."workspace_group"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "governance_group" ADD CONSTRAINT "governance_group_chosen_by_fk" FOREIGN KEY ("workspace_id","chosen_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "governance_group_workspace_id_subject_group_id_active_key" ON "governance_group" USING btree ("workspace_id","subject","group_id") WHERE "governance_group"."status" = 'active';--> statement-breakpoint
ALTER TABLE "workspace" ADD CONSTRAINT "workspace_skill_creation_check" CHECK ("workspace"."skill_creation" in ('everyone', 'owners', 'groups'));--> statement-breakpoint
ALTER TABLE "workspace" ADD CONSTRAINT "workspace_agent_creation_check" CHECK ("workspace"."agent_creation" in ('everyone', 'owners', 'groups'));