CREATE TABLE "lifecycle_email" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"outcome" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "lifecycle_email_kind_check" CHECK ("lifecycle_email"."kind" in ('welcome', 'first_task_nudge', 'invite_nudge', 'trial_ending_5_days', 'trial_ending_1_day', 'trial_ended')),
	CONSTRAINT "lifecycle_email_outcome_check" CHECK ("lifecycle_email"."outcome" is null or "lifecycle_email"."outcome" in ('sent', 'not_sent', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "workspace_onboarding" ADD COLUMN "first_value_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_onboarding" ADD COLUMN "source_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_onboarding" ADD COLUMN "activated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lifecycle_email" ADD CONSTRAINT "lifecycle_email_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lifecycle_email" ADD CONSTRAINT "lifecycle_email_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lifecycle_email_workspace_id_kind_user_id_key" ON "lifecycle_email" USING btree ("workspace_id","kind","user_id");