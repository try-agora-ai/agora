CREATE TABLE "billing_customer" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"customer_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "billing_customer_provider_check" CHECK ("billing_customer"."provider" in ('stripe'))
);
--> statement-breakpoint
ALTER TABLE "billing_customer" ADD CONSTRAINT "billing_customer_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_customer_workspace_id_key" ON "billing_customer" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_customer_provider_customer_id_key" ON "billing_customer" USING btree ("provider","customer_id");