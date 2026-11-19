CREATE TABLE "workspace_feature" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"feature" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'enabled' NOT NULL,
	"disabled_at" timestamp with time zone,
	CONSTRAINT "workspace_feature_status_check" CHECK ("workspace_feature"."status" in ('enabled', 'disabled')),
	CONSTRAINT "workspace_feature_disabled_at_check" CHECK (("workspace_feature"."status" = 'disabled') = ("workspace_feature"."disabled_at" is not null)),
	CONSTRAINT "workspace_feature_feature_check" CHECK ("workspace_feature"."feature" in ('subscription_models'))
);
--> statement-breakpoint
ALTER TABLE "workspace_feature" ADD CONSTRAINT "workspace_feature_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_feature_workspace_id_feature_enabled_key" ON "workspace_feature" USING btree ("workspace_id","feature") WHERE "workspace_feature"."status" = 'enabled';