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
ALTER TABLE "room_member" DROP CONSTRAINT "room_member_workspace_member_fk";
--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "logo" text;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "metadata" jsonb;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD COLUMN "can_manage_agents" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invite" ADD CONSTRAINT "invite_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite" ADD CONSTRAINT "invite_inviter_id_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invite_workspace_id_email_pending_key" ON "invite" USING btree ("workspace_id","email") WHERE "invite"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "room_member" ADD CONSTRAINT "room_member_workspace_member_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- ADR-0024: the workspace never stays without an Owner. Demoting or removing the last one (including leaving, or
-- any code path that touches the row) is refused here, in the transaction of the change. Locking the workspace row
-- first makes two simultaneous changes take turns: the second one counts after the first committed. NO KEY UPDATE
-- does not block inserts that only reference the workspace (Rooms, members, invites).
CREATE FUNCTION "workspace_member_keep_an_owner"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	PERFORM 1 FROM "workspace" WHERE "id" = OLD."workspace_id" FOR NO KEY UPDATE;
	-- The workspace itself is being deleted: its members go with it.
	IF NOT FOUND THEN
		RETURN NULL;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM "workspace_member" WHERE "workspace_id" = OLD."workspace_id" AND "role" = 'owner') THEN
		RAISE EXCEPTION 'the workspace needs at least one Owner'
			USING ERRCODE = 'check_violation', CONSTRAINT = 'workspace_member_last_owner';
	END IF;
	RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER "workspace_member_keep_an_owner" AFTER UPDATE OF "role" OR DELETE ON "workspace_member"
	FOR EACH ROW WHEN (OLD."role" = 'owner') EXECUTE FUNCTION "workspace_member_keep_an_owner"();
