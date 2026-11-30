CREATE TABLE "trial_claim" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trial_claim_email_unique" UNIQUE("email"),
	CONSTRAINT "trial_claim_email_check" CHECK ("trial_claim"."email" = lower("trial_claim"."email"))
);
--> statement-breakpoint
ALTER TABLE "trial_claim" ADD CONSTRAINT "trial_claim_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;