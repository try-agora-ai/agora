CREATE TABLE "memory_item" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"room_id" uuid,
	"owner_user_id" uuid,
	"kind" text NOT NULL,
	"statement" text NOT NULL,
	"rationale" text,
	"assignee_user_id" uuid,
	"due_at" timestamp with time zone,
	"valid_from" timestamp with time zone NOT NULL,
	"valid_to" timestamp with time zone,
	"recorded_at" timestamp with time zone NOT NULL,
	"superseded_at" timestamp with time zone,
	"supersedes_id" uuid,
	"status" text NOT NULL,
	"expires_at" timestamp with time zone,
	"source_seqs" bigint[] NOT NULL,
	"source_kind" text NOT NULL,
	"origin_collection_ids" uuid[] DEFAULT '{}' NOT NULL,
	"proposed_by_type" text NOT NULL,
	"proposed_by_id" uuid NOT NULL,
	"run_id" uuid,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"retracted_by" uuid,
	"retracted_at" timestamp with time zone,
	"confidence" double precision,
	"statement_hash" text,
	"last_used_at" timestamp with time zone,
	"content_erased_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "memory_item_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "memory_item_scope_check" CHECK ("memory_item"."scope" in ('room', 'personal')),
	CONSTRAINT "memory_item_room_scope_check" CHECK (("memory_item"."scope" = 'room') = ("memory_item"."room_id" is not null)),
	CONSTRAINT "memory_item_personal_scope_check" CHECK (("memory_item"."scope" = 'personal') = ("memory_item"."owner_user_id" is not null)),
	CONSTRAINT "memory_item_kind_check" CHECK ("memory_item"."kind" in ('decision', 'commitment', 'fact', 'open_question', 'preference')),
	CONSTRAINT "memory_item_room_kind_check" CHECK ("memory_item"."scope" <> 'room' or "memory_item"."kind" <> 'preference'),
	CONSTRAINT "memory_item_status_check" CHECK ("memory_item"."status" in ('suggested', 'active', 'superseded', 'retracted', 'declined', 'expired')),
	CONSTRAINT "memory_item_source_kind_check" CHECK ("memory_item"."source_kind" in ('person_message', 'agent_answer', 'manual')),
	CONSTRAINT "memory_item_proposed_by_type_check" CHECK ("memory_item"."proposed_by_type" in ('user', 'agent')),
	CONSTRAINT "memory_item_active_confirmed_check" CHECK ("memory_item"."status" <> 'active' or ("memory_item"."confirmed_by" is not null and "memory_item"."confirmed_at" is not null)),
	CONSTRAINT "memory_item_superseded_at_check" CHECK (("memory_item"."status" = 'superseded') = ("memory_item"."superseded_at" is not null)),
	CONSTRAINT "memory_item_retracted_check" CHECK (("memory_item"."status" = 'retracted') = ("memory_item"."retracted_at" is not null and "memory_item"."retracted_by" is not null)),
	CONSTRAINT "memory_item_statement_length_check" CHECK (char_length("memory_item"."statement") <= 280),
	CONSTRAINT "memory_item_rationale_length_check" CHECK (char_length("memory_item"."rationale") <= 500),
	CONSTRAINT "memory_item_erased_check" CHECK (case when "memory_item"."content_erased_at" is null then "memory_item"."statement_hash" is not null
        else "memory_item"."statement" = '' and "memory_item"."rationale" is null and "memory_item"."statement_hash" is null end)
);
--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
ALTER TABLE "room" ADD COLUMN "memory_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_assignee_user_id_user_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_confirmed_by_user_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_retracted_by_user_id_fk" FOREIGN KEY ("retracted_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_room_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_supersedes_fk" FOREIGN KEY ("workspace_id","supersedes_id") REFERENCES "public"."memory_item"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_item_room_live_idx" ON "memory_item" USING btree ("workspace_id","room_id","status") WHERE "memory_item"."status" in ('suggested', 'active');--> statement-breakpoint
CREATE UNIQUE INDEX "memory_item_room_id_statement_hash_key" ON "memory_item" USING btree ("room_id","statement_hash") WHERE "memory_item"."status" in ('suggested', 'active') and "memory_item"."room_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "memory_item_supersedes_id_key" ON "memory_item" USING btree ("supersedes_id") WHERE "memory_item"."supersedes_id" is not null;--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'reaction.changed', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended', 'member.reinstated', 'approval.requested', 'approval.approved', 'approval.declined', 'approval.expired', 'action.finished', 'approval.cancelled', 'room.archived', 'room.restored', 'agent.suspended', 'agent.reinstated', 'creation.proposed', 'creation.completed', 'creation.declined', 'memory.confirmed', 'memory.superseded', 'memory.retracted', 'memory.erased'));