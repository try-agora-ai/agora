CREATE TABLE "collection_group_grant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"granted_by" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "collection_group_grant_role_check" CHECK ("collection_group_grant"."role" in ('reader', 'maintainer')),
	CONSTRAINT "collection_group_grant_status_check" CHECK ("collection_group_grant"."status" in ('active', 'revoked')),
	CONSTRAINT "collection_group_grant_revoked_at_check" CHECK (("collection_group_grant"."status" = 'revoked') = ("collection_group_grant"."revoked_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "workspace_group" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "workspace_group_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "workspace_group_status_check" CHECK ("workspace_group"."status" in ('active', 'removed')),
	CONSTRAINT "workspace_group_removed_at_check" CHECK (("workspace_group"."status" = 'removed') = ("workspace_group"."removed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "workspace_group_member" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "workspace_group_member_status_check" CHECK ("workspace_group_member"."status" in ('active', 'removed')),
	CONSTRAINT "workspace_group_member_removed_at_check" CHECK (("workspace_group_member"."status" = 'removed') = ("workspace_group_member"."removed_at" is not null))
);
--> statement-breakpoint
DROP INDEX "collection_grant_collection_id_user_id_active_key";--> statement-breakpoint
ALTER TABLE "collection_grant" ADD COLUMN "group_id" uuid;--> statement-breakpoint
ALTER TABLE "collection_group_grant" ADD CONSTRAINT "collection_group_grant_collection_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_group_grant" ADD CONSTRAINT "collection_group_grant_group_fk" FOREIGN KEY ("workspace_id","group_id") REFERENCES "public"."workspace_group"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_group_grant" ADD CONSTRAINT "collection_group_grant_granted_by_fk" FOREIGN KEY ("workspace_id","granted_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_group" ADD CONSTRAINT "workspace_group_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_group" ADD CONSTRAINT "workspace_group_created_by_fk" FOREIGN KEY ("workspace_id","created_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_group_member" ADD CONSTRAINT "workspace_group_member_group_fk" FOREIGN KEY ("workspace_id","group_id") REFERENCES "public"."workspace_group"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_group_member" ADD CONSTRAINT "workspace_group_member_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_group_member" ADD CONSTRAINT "workspace_group_member_added_by_fk" FOREIGN KEY ("workspace_id","added_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "collection_group_grant_collection_id_group_id_active_key" ON "collection_group_grant" USING btree ("collection_id","group_id") WHERE "collection_group_grant"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_group_workspace_id_name_active_key" ON "workspace_group" USING btree ("workspace_id",lower("name")) WHERE "workspace_group"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_group_member_group_id_user_id_active_key" ON "workspace_group_member" USING btree ("group_id","user_id") WHERE "workspace_group_member"."status" = 'active';--> statement-breakpoint
ALTER TABLE "collection_grant" ADD CONSTRAINT "collection_grant_group_fk" FOREIGN KEY ("workspace_id","group_id") REFERENCES "public"."workspace_group"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "collection_grant_collection_id_user_id_group_id_active_key" ON "collection_grant" USING btree ("collection_id","user_id","group_id") WHERE "collection_grant"."status" = 'active' and "collection_grant"."group_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "collection_grant_collection_id_user_id_active_key" ON "collection_grant" USING btree ("collection_id","user_id") WHERE "collection_grant"."status" = 'active' and "collection_grant"."group_id" is null;