CREATE TABLE "reply_rating" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"message_seq" bigint NOT NULL,
	"agent_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"rating" text,
	"reason" text,
	"note" text,
	"correction_seq" bigint,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "reply_rating_rating_check" CHECK ("reply_rating"."rating" is null or "reply_rating"."rating" in ('up', 'down')),
	CONSTRAINT "reply_rating_reason_check" CHECK ("reply_rating"."reason" is null or ("reply_rating"."reason" in ('wrong_facts', 'missed_context', 'tone', 'other') and "reply_rating"."rating" = 'down')),
	CONSTRAINT "reply_rating_note_check" CHECK ("reply_rating"."note" is null or ("reply_rating"."rating" = 'down' and char_length("reply_rating"."note") <= 500))
);
--> statement-breakpoint
ALTER TABLE "memory_item" ADD COLUMN "retracted_reason" text;--> statement-breakpoint
ALTER TABLE "memory_item" ADD COLUMN "retracted_note" text;--> statement-breakpoint
ALTER TABLE "reply_rating" ADD CONSTRAINT "reply_rating_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_rating" ADD CONSTRAINT "reply_rating_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agent"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_rating" ADD CONSTRAINT "reply_rating_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_member"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reply_rating_room_id_message_seq_user_id_key" ON "reply_rating" USING btree ("room_id","message_seq","user_id");--> statement-breakpoint
CREATE INDEX "reply_rating_workspace_id_agent_id_idx" ON "reply_rating" USING btree ("workspace_id","agent_id");--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_retracted_reason_check" CHECK ("memory_item"."retracted_reason" is null or ("memory_item"."retracted_reason" in ('undo', 'outdated', 'wrong', 'other') and "memory_item"."retracted_at" is not null));--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_retracted_note_length_check" CHECK (char_length("memory_item"."retracted_note") <= 280);