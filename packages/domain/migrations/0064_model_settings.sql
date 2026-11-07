CREATE TABLE "model_setting" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"disabled_providers" text[] DEFAULT '{}'::text[] NOT NULL,
	"disabled_models" text[] DEFAULT '{}'::text[] NOT NULL,
	"default_model" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "model_setting" ADD CONSTRAINT "model_setting_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "model_setting_workspace_id_key" ON "model_setting" USING btree ("workspace_id");