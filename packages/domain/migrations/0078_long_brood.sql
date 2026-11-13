CREATE TABLE "call_invite" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"uid" text NOT NULL,
	"sequence" integer NOT NULL,
	"room_id" uuid NOT NULL,
	"call_id" uuid,
	"starts_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "call_invite_workspace_id_agent_id_uid_key" UNIQUE("workspace_id","agent_id","uid")
);
--> statement-breakpoint
ALTER TABLE "call_invite" ADD CONSTRAINT "call_invite_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_invite" ADD CONSTRAINT "call_invite_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_invite" ADD CONSTRAINT "call_invite_call_fk" FOREIGN KEY ("workspace_id","call_id") REFERENCES "public"."call"("workspace_id","id") ON DELETE no action ON UPDATE no action;