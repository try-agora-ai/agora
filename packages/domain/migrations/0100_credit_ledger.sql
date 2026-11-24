CREATE TABLE "credit_balance" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"available_millicredits" bigint NOT NULL,
	"reserved_millicredits" bigint NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "credit_balance_available_check" CHECK ("credit_balance"."available_millicredits" >= 0),
	CONSTRAINT "credit_balance_reserved_check" CHECK ("credit_balance"."reserved_millicredits" >= 0)
);
--> statement-breakpoint
CREATE TABLE "credit_entry" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_millicredits" bigint NOT NULL,
	"idempotency_key" text NOT NULL,
	"actor" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "credit_entry_amount_check" CHECK ("credit_entry"."amount_millicredits" <> 0),
	CONSTRAINT "credit_entry_kind_check" CHECK ("credit_entry"."kind" in ('grant', 'reserve', 'release', 'debit', 'refund', 'expire', 'adjust')),
	CONSTRAINT "credit_entry_sign_check" CHECK (("credit_entry"."kind" in ('grant', 'release', 'refund') and "credit_entry"."amount_millicredits" > 0) or ("credit_entry"."kind" in ('reserve', 'debit', 'expire') and "credit_entry"."amount_millicredits" < 0) or "credit_entry"."kind" = 'adjust')
);
--> statement-breakpoint
CREATE TABLE "credit_grant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_millicredits" bigint NOT NULL,
	"expires_at" timestamp with time zone,
	"priority" integer NOT NULL,
	"source" text NOT NULL,
	"granted_by" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "credit_grant_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "credit_grant_amount_check" CHECK ("credit_grant"."amount_millicredits" > 0),
	CONSTRAINT "credit_grant_kind_check" CHECK ("credit_grant"."kind" in ('plan_monthly', 'promotional', 'top_up', 'operator_adjustment'))
);
--> statement-breakpoint
ALTER TABLE "credit_balance" ADD CONSTRAINT "credit_balance_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_entry" ADD CONSTRAINT "credit_entry_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_entry" ADD CONSTRAINT "credit_entry_grant_fk" FOREIGN KEY ("workspace_id","grant_id") REFERENCES "public"."credit_grant"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_grant" ADD CONSTRAINT "credit_grant_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_balance_workspace_id_key" ON "credit_balance" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_entry_workspace_id_kind_idempotency_key_grant_id_key" ON "credit_entry" USING btree ("workspace_id","kind","idempotency_key","grant_id");--> statement-breakpoint
CREATE INDEX "credit_entry_workspace_id_grant_id_idx" ON "credit_entry" USING btree ("workspace_id","grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_grant_workspace_id_idempotency_key_key" ON "credit_grant" USING btree ("workspace_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "credit_grant_workspace_id_expires_at_idx" ON "credit_grant" USING btree ("workspace_id","expires_at");--> statement-breakpoint
-- ADR-0146: the credit ledger only grows. A grant and an entry are never changed or deleted, by any code path or by
-- hand; a correction is another entry. TRUNCATE, used only by the tests to empty their database, does not fire row
-- triggers.
CREATE FUNCTION "credit_ledger_refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION '% only receives inserts: % refused', TG_TABLE_NAME, TG_OP USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER "credit_grant_append_only" BEFORE UPDATE OR DELETE ON "credit_grant"
	FOR EACH ROW EXECUTE FUNCTION "credit_ledger_refuse_change"();--> statement-breakpoint
CREATE TRIGGER "credit_entry_append_only" BEFORE UPDATE OR DELETE ON "credit_entry"
	FOR EACH ROW EXECUTE FUNCTION "credit_ledger_refuse_change"();
