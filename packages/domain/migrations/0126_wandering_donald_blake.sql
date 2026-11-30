CREATE TABLE "run_welcome" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"first_task" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "room" ADD COLUMN "welcome_new_members" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "run_welcome" ADD CONSTRAINT "run_welcome_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_welcome" ADD CONSTRAINT "run_welcome_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_welcome" ADD CONSTRAINT "run_welcome_run_fk" FOREIGN KEY ("workspace_id","run_id") REFERENCES "public"."run"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "run_welcome_room_id_user_id_key" ON "run_welcome" USING btree ("workspace_id","room_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "run_welcome_run_id_key" ON "run_welcome" USING btree ("run_id");