CREATE TABLE "credit_warning" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"cycle_started_at" timestamp with time zone NOT NULL,
	"threshold" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "credit_warning_threshold_check" CHECK ("credit_warning"."threshold" in (50, 80, 100))
);
--> statement-breakpoint
ALTER TABLE "credit_warning" ADD CONSTRAINT "credit_warning_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_warning_workspace_id_cycle_started_at_threshold_key" ON "credit_warning" USING btree ("workspace_id","cycle_started_at","threshold");