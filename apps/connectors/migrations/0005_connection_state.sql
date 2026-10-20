ALTER TABLE "connector" ADD COLUMN "connection_state" text DEFAULT 'authorized' NOT NULL;--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "reconnect_reason" text;--> statement-breakpoint
ALTER TABLE "connector" ADD COLUMN "reconnections" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "connector" ADD CONSTRAINT "connector_connection_state_check" CHECK ("connector"."connection_state" in ('authorized', 'needs_reconnecting'));--> statement-breakpoint
ALTER TABLE "connector" ADD CONSTRAINT "connector_reconnect_reason_check" CHECK (case when "connector"."connection_state" = 'needs_reconnecting' then "connector"."reconnect_reason" in ('credential_invalid', 'provider_unauthorized') else "connector"."reconnect_reason" is null end);