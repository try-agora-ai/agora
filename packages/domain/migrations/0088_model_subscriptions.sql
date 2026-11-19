CREATE TABLE "model_subscription" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"status" text NOT NULL,
	"authorization_id" uuid,
	"credential_id" uuid,
	"account_id" text,
	"account_email" text,
	"connected_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"retire_credential_id" uuid,
	"settle_authorization" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_subscription_provider_check" CHECK ("model_subscription"."provider" in ('openai-codex')),
	CONSTRAINT "model_subscription_status_check" CHECK ("model_subscription"."status" in ('connecting', 'connected', 'ended')),
	CONSTRAINT "model_subscription_ended_at_check" CHECK (("model_subscription"."status" = 'ended') = ("model_subscription"."ended_at" is not null)),
	CONSTRAINT "model_subscription_connected_check" CHECK (("model_subscription"."credential_id" is not null) = ("model_subscription"."connected_at" is not null and "model_subscription"."account_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "model_subscription" ADD CONSTRAINT "model_subscription_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "model_subscription_workspace_id_provider_live_key" ON "model_subscription" USING btree ("workspace_id","provider") WHERE "model_subscription"."status" <> 'ended';