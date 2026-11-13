CREATE TABLE "workspace_onboarding" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"company_description" text,
	"company_answered_at" timestamp with time zone,
	"team_template" text,
	"team_chosen_at" timestamp with time zone,
	"invite_step_done_at" timestamp with time zone,
	"checklist_dismissed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_onboarding_workspace_id_key" UNIQUE("workspace_id")
);
--> statement-breakpoint
ALTER TABLE "workspace_onboarding" ADD CONSTRAINT "workspace_onboarding_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;