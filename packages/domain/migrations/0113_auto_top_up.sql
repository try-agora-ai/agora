CREATE TABLE "auto_top_up" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"threshold_credits" integer NOT NULL,
	"pack_credits" integer NOT NULL,
	"monthly_limit_credits" integer NOT NULL,
	"paused_reason" text,
	"turned_off_at" timestamp with time zone,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auto_top_up_threshold_check" CHECK ("auto_top_up"."threshold_credits" > 0),
	CONSTRAINT "auto_top_up_limit_check" CHECK ("auto_top_up"."monthly_limit_credits" >= "auto_top_up"."pack_credits"),
	CONSTRAINT "auto_top_up_paused_reason_check" CHECK ("auto_top_up"."paused_reason" is null or "auto_top_up"."paused_reason" in ('payment_failed', 'no_payment_method'))
);
--> statement-breakpoint
CREATE TABLE "auto_top_up_charge" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"period" text NOT NULL,
	"sequence" integer NOT NULL,
	"credits" integer NOT NULL,
	"amount_usd_cents" integer NOT NULL,
	"status" text NOT NULL,
	"invoice_id" text,
	"attempts" integer NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	"settled_by" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auto_top_up_charge_settled_at_check" CHECK (("auto_top_up_charge"."settled_at" is null) = ("auto_top_up_charge"."status" in ('pending', 'abandoned')) and ("auto_top_up_charge"."settled_by" is null) = ("auto_top_up_charge"."settled_at" is null)),
	CONSTRAINT "auto_top_up_charge_credits_check" CHECK ("auto_top_up_charge"."credits" > 0),
	CONSTRAINT "auto_top_up_charge_status_check" CHECK ("auto_top_up_charge"."status" in ('pending', 'paid', 'failed', 'abandoned'))
);
--> statement-breakpoint
ALTER TABLE "auto_top_up" ADD CONSTRAINT "auto_top_up_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_top_up_charge" ADD CONSTRAINT "auto_top_up_charge_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "auto_top_up_workspace_id_key" ON "auto_top_up" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auto_top_up_charge_workspace_id_period_sequence_key" ON "auto_top_up_charge" USING btree ("workspace_id","period","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "auto_top_up_charge_open_key" ON "auto_top_up_charge" USING btree ("workspace_id") WHERE "auto_top_up_charge"."status" in ('pending', 'abandoned');