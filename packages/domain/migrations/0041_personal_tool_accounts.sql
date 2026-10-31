CREATE TABLE "tool_account" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"credential_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "tool_account_status_check" CHECK ("tool_account"."status" in ('active', 'removed')),
	CONSTRAINT "tool_account_removed_at_check" CHECK (("tool_account"."status" = 'removed') = ("tool_account"."removed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "oauth_state" ADD COLUMN "own_account" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tool" ADD COLUMN "account_mode" text DEFAULT 'shared' NOT NULL;--> statement-breakpoint
ALTER TABLE "tool_account" ADD CONSTRAINT "tool_account_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_account" ADD CONSTRAINT "tool_account_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tool_account_tool_id_user_id_active_key" ON "tool_account" USING btree ("tool_id","user_id") WHERE "tool_account"."status" = 'active';--> statement-breakpoint
CREATE INDEX "tool_account_workspace_id_tool_id_idx" ON "tool_account" USING btree ("workspace_id","tool_id");--> statement-breakpoint
ALTER TABLE "oauth_state" ADD CONSTRAINT "oauth_state_own_account_check" CHECK (not "oauth_state"."own_account" or "oauth_state"."tool_id" is not null);--> statement-breakpoint
ALTER TABLE "tool" ADD CONSTRAINT "tool_account_mode_check" CHECK ("tool"."account_mode" in ('shared', 'personal'));--> statement-breakpoint
ALTER TABLE "tool" ADD CONSTRAINT "tool_personal_oauth_check" CHECK ("tool"."account_mode" = 'shared' or "tool"."auth_method" = 'oauth');