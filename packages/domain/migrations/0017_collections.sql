CREATE TABLE "collection" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "collection_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "collection_status_check" CHECK ("collection"."status" in ('active', 'removed')),
	CONSTRAINT "collection_removed_at_check" CHECK (("collection"."status" = 'removed') = ("collection"."removed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "collection_grant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"granted_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"revoked_by" uuid,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "collection_grant_status_check" CHECK ("collection_grant"."status" in ('active', 'revoked')),
	CONSTRAINT "collection_grant_revoked_at_check" CHECK (("collection_grant"."status" = 'revoked') = ("collection_grant"."revoked_at" is not null)),
	CONSTRAINT "collection_grant_revoked_by_check" CHECK (("collection_grant"."revoked_at" is null) = ("collection_grant"."revoked_by" is null))
);
--> statement-breakpoint
CREATE TABLE "collection_item" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	"node_id" text,
	"title" text NOT NULL,
	"node_kind" text,
	"created_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "collection_item_status_check" CHECK ("collection_item"."status" in ('active', 'removed')),
	CONSTRAINT "collection_item_removed_at_check" CHECK (("collection_item"."status" = 'removed') = ("collection_item"."removed_at" is not null)),
	CONSTRAINT "collection_item_node_kind_check" CHECK (("collection_item"."node_id" is null) = ("collection_item"."node_kind" is null))
);
--> statement-breakpoint
ALTER TABLE "audit_entry" DROP CONSTRAINT "audit_entry_type_check";--> statement-breakpoint
ALTER TABLE "audit_entry" ALTER COLUMN "room_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "collection_id" uuid;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD COLUMN "subject_id" uuid;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_created_by_fk" FOREIGN KEY ("workspace_id","created_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_grant" ADD CONSTRAINT "collection_grant_collection_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_grant" ADD CONSTRAINT "collection_grant_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_grant" ADD CONSTRAINT "collection_grant_granted_by_fk" FOREIGN KEY ("workspace_id","granted_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_grant" ADD CONSTRAINT "collection_grant_revoked_by_fk" FOREIGN KEY ("workspace_id","revoked_by") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_item" ADD CONSTRAINT "collection_item_collection_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "collection_workspace_id_name_active_key" ON "collection" USING btree ("workspace_id",lower("name")) WHERE "collection"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "collection_grant_collection_id_user_id_active_key" ON "collection_grant" USING btree ("collection_id","user_id") WHERE "collection_grant"."status" = 'active';--> statement-breakpoint
CREATE INDEX "collection_grant_workspace_id_user_id_idx" ON "collection_grant" USING btree ("workspace_id","user_id") WHERE "collection_grant"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "collection_item_collection_id_node_active_key" ON "collection_item" USING btree ("collection_id","data_source_id",coalesce("node_id", '')) WHERE "collection_item"."status" = 'active';--> statement-breakpoint
CREATE INDEX "collection_item_workspace_id_collection_id_idx" ON "collection_item" USING btree ("workspace_id","collection_id");--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_subject_fk" FOREIGN KEY ("workspace_id","subject_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_subject_check" CHECK (case when "audit_entry"."type" = 'owner.room_opened'
        then "audit_entry"."room_id" is not null and "audit_entry"."collection_id" is null and "audit_entry"."subject_id" is null
        else "audit_entry"."room_id" is null and "audit_entry"."collection_id" is not null and "audit_entry"."subject_id" is not null end);--> statement-breakpoint
ALTER TABLE "audit_entry" ADD CONSTRAINT "audit_entry_type_check" CHECK ("audit_entry"."type" in ('owner.room_opened', 'access.granted', 'access.revoked'));