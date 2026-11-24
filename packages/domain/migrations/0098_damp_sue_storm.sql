ALTER TABLE "agent_version" ALTER COLUMN "created_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_version" ADD COLUMN "system_change" text;--> statement-breakpoint
ALTER TABLE "agent_version" ADD CONSTRAINT "agent_version_system_change_check" CHECK ("agent_version"."system_change" in ('model_retired'));--> statement-breakpoint
ALTER TABLE "agent_version" ADD CONSTRAINT "agent_version_author_check" CHECK (("agent_version"."created_by" is null) = ("agent_version"."system_change" is not null));