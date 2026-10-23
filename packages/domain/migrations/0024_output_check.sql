ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_subject_check";--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "score" double precision;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "latency_ms" integer;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "reason" text;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_entry_workspace_id_run_id_output_check_key" ON "audit_entry" USING btree ("workspace_id","run_id") WHERE "audit_entry"."type" like 'output_check.%';--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_output_check_check" CHECK (case when "audit_entry"."type" in ('output_check.passed', 'output_check.flagged')
        then "audit_entry"."run_id" is not null and "audit_entry"."latency_ms" is not null and "audit_entry"."latency_ms" >= 0
          and "audit_entry"."score" is not null and "audit_entry"."score" between 0 and 1 and "audit_entry"."reason" is null
        when "audit_entry"."type" = 'output_check.failed'
        then "audit_entry"."run_id" is not null and "audit_entry"."latency_ms" is not null and "audit_entry"."latency_ms" >= 0
          and "audit_entry"."score" is null and "audit_entry"."reason" is not null and "audit_entry"."reason" in ('timeout', 'error')
        else "audit_entry"."run_id" is null and "audit_entry"."latency_ms" is null and "audit_entry"."score" is null and "audit_entry"."reason" is null end);--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked', 'output_check.passed', 'output_check.flagged', 'output_check.failed'));--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_subject_check" CHECK (case when "audit_entry"."type" in ('access.granted', 'access.revoked')
        then "audit_entry"."room_id" is null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null
        else "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null end);