CREATE TABLE "signup_invite" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"status" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_by" uuid,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signup_invite_status_check" CHECK ("signup_invite"."status" in ('pending', 'used', 'revoked')),
	CONSTRAINT "signup_invite_email_check" CHECK ("signup_invite"."email" = lower("signup_invite"."email")),
	CONSTRAINT "signup_invite_used_at_check" CHECK (("signup_invite"."status" = 'used') = ("signup_invite"."used_at" is not null)),
	CONSTRAINT "signup_invite_revoked_at_check" CHECK (("signup_invite"."status" = 'revoked') = ("signup_invite"."revoked_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "waitlist_entry" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waitlist_entry_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
ALTER TABLE "signup_invite" ADD CONSTRAINT "signup_invite_used_by_user_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entry" ADD CONSTRAINT "waitlist_entry_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "signup_invite_email_pending_key" ON "signup_invite" USING btree ("email") WHERE "signup_invite"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "signup_invite_email_idx" ON "signup_invite" USING btree ("email","created_at");