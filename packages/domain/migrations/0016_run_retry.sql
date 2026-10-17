DROP INDEX "run_room_id_trigger_seq_agent_id_key";--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "retry_of" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "run_workspace_id_id_key" ON "run" USING btree ("workspace_id","id");--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_retry_of_fk" FOREIGN KEY ("workspace_id","retry_of") REFERENCES "public"."run"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "run_retry_of_key" ON "run" USING btree ("retry_of");--> statement-breakpoint
CREATE UNIQUE INDEX "run_room_id_trigger_seq_agent_id_key" ON "run" USING btree ("room_id","trigger_seq","agent_id") WHERE "run"."retry_of" is null;
