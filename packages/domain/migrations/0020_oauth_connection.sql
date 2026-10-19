CREATE TABLE "oauth_state" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"state_hash" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "oauth_state_state_hash_unique" UNIQUE("state_hash"),
	CONSTRAINT "oauth_state_provider_check" CHECK ("oauth_state"."provider" in ('notion', 'google_drive'))
);
--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "connected_by" uuid;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "connected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "account_id" text;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "account_name" text;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "account_email" text;--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "credential_id" uuid;--> statement-breakpoint
ALTER TABLE "oauth_state" ADD CONSTRAINT "oauth_state_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_state" ADD CONSTRAINT "oauth_state_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_connected_by_fk" FOREIGN KEY ("workspace_id","connected_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_oauth_check" CHECK (case when "connection"."kind" = 'files' then "connection"."connected_by" is null and "connection"."connected_at" is null and "connection"."account_id" is null and "connection"."credential_id" is null else "connection"."connected_by" is not null and "connection"."connected_at" is not null and "connection"."account_id" is not null and "connection"."credential_id" is not null end);