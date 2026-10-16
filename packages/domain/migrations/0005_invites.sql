CREATE TABLE "invite" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"status" text NOT NULL,
	"inviter_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invite_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "invite_role_check" CHECK ("invite"."role" in ('member')),
	CONSTRAINT "invite_status_check" CHECK ("invite"."status" in ('pending', 'accepted', 'revoked')),
	CONSTRAINT "invite_email_check" CHECK ("invite"."email" = lower("invite"."email"))
);
--> statement-breakpoint
DROP INDEX "workspace_member_user_id_key";--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "logo" text;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "metadata" jsonb;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD COLUMN "can_manage_agents" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invite" ADD CONSTRAINT "invite_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite" ADD CONSTRAINT "invite_inviter_id_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invite_workspace_id_email_pending_key" ON "invite" USING btree ("workspace_id","email") WHERE "invite"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_member_user_id_key" ON "workspace_member" USING btree ("user_id") WHERE "workspace_member"."status" = 'active';--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_status_check" CHECK ("workspace_member"."status" in ('active', 'removed'));--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_removed_at_check" CHECK (("workspace_member"."status" = 'removed') = ("workspace_member"."removed_at" is not null));--> statement-breakpoint
-- ADR-0026: the workspace never stays without an active Owner. Demoting or removing the last one (removing is an
-- update of "status", ADR-0024; a removed Owner is no Owner) is refused here, in the transaction of the change, for
-- any code path that touches the row. Locking the workspace row first makes two simultaneous changes take turns:
-- the second one counts after the first committed. NO KEY UPDATE does not block inserts that only reference the
-- workspace (Rooms, members, invites).
CREATE FUNCTION "workspace_member_keep_an_owner"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	PERFORM 1 FROM "workspace" WHERE "id" = OLD."workspace_id" FOR NO KEY UPDATE;
	-- The workspace itself is being deleted: its members go with it.
	IF NOT FOUND THEN
		RETURN NULL;
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM "workspace_member"
		WHERE "workspace_id" = OLD."workspace_id" AND "role" = 'owner' AND "status" = 'active'
	) THEN
		RAISE EXCEPTION 'the workspace needs at least one Owner'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'workspace_member_last_owner';
	END IF;
	RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER "workspace_member_keep_an_owner" AFTER UPDATE OF "role", "status" OR DELETE ON "workspace_member"
	FOR EACH ROW WHEN (OLD."role" = 'owner' AND OLD."status" = 'active') EXECUTE FUNCTION "workspace_member_keep_an_owner"();
