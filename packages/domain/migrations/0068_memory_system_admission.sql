ALTER TABLE "memory_item" DROP CONSTRAINT "memory_item_status_check";--> statement-breakpoint
ALTER TABLE "memory_item" DROP CONSTRAINT "memory_item_proposed_by_type_check";--> statement-breakpoint
ALTER TABLE "memory_item" DROP CONSTRAINT "memory_item_active_confirmed_check";--> statement-breakpoint
ALTER TABLE "room_event" DROP CONSTRAINT "room_event_type_check";--> statement-breakpoint
DROP INDEX "memory_item_room_live_idx";--> statement-breakpoint
DROP INDEX "memory_item_room_id_statement_hash_key";--> statement-breakpoint
ALTER TABLE "memory_item" ALTER COLUMN "proposed_by_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "room_memory_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_item" ADD COLUMN "admission" jsonb;--> statement-breakpoint
ALTER TABLE "memory_item" ADD COLUMN "contested_by" uuid;--> statement-breakpoint
ALTER TABLE "memory_item" ADD COLUMN "contested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memory_item" ADD COLUMN "reprocess_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memory_item" ADD COLUMN "conflict_with_id" uuid;--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_contested_by_user_id_fk" FOREIGN KEY ("contested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_conflict_fk" FOREIGN KEY ("workspace_id","conflict_with_id") REFERENCES "public"."memory_item"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_item_room_live_idx" ON "memory_item" USING btree ("workspace_id","room_id","status") WHERE "memory_item"."status" in ('suggested', 'active', 'suspended', 'conflicted');--> statement-breakpoint
CREATE UNIQUE INDEX "memory_item_room_id_statement_hash_key" ON "memory_item" USING btree ("room_id","statement_hash") WHERE "memory_item"."status" in ('suggested', 'active', 'suspended', 'conflicted') and "memory_item"."room_id" is not null;--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_system_author_check" CHECK (("memory_item"."proposed_by_type" = 'system') = ("memory_item"."proposed_by_id" is null));--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_system_admission_check" CHECK ("memory_item"."proposed_by_type" <> 'system' or (
      "memory_item"."scope" = 'room' and "memory_item"."confirmed_by" is null and "memory_item"."confirmed_at" is null and (
        "memory_item"."content_erased_at" is not null or (
          "memory_item"."admission" is not null and "memory_item"."admission"->>'verdict' = 'supported'
          and jsonb_typeof("memory_item"."admission"->'evidence') = 'array'
          and jsonb_array_length("memory_item"."admission"->'evidence') > 0
          and coalesce(length("memory_item"."admission"->>'validatedAt'), 0) > 0
          and coalesce(length("memory_item"."admission"->'extractor'->>'model'), 0) > 0
          and coalesce(length("memory_item"."admission"->'extractor'->>'version'), 0) > 0
          and coalesce(length("memory_item"."admission"->'extractor'->>'configuration'), 0) > 0
          and coalesce(length("memory_item"."admission"->'verifier'->>'model'), 0) > 0
          and coalesce(length("memory_item"."admission"->'verifier'->>'version'), 0) > 0
          and coalesce(length("memory_item"."admission"->'verifier'->>'configuration'), 0) > 0
          and cardinality("memory_item"."source_seqs") > 0
        )
      )));--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_suspension_check" CHECK ("memory_item"."status" <> 'suspended' or (
      "memory_item"."contested_by" is not null and "memory_item"."contested_at" is not null and "memory_item"."reprocess_requested_at" is not null));--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_status_check" CHECK ("memory_item"."status" in ('suggested', 'active', 'superseded', 'retracted', 'declined', 'expired', 'suspended', 'conflicted'));--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_proposed_by_type_check" CHECK ("memory_item"."proposed_by_type" in ('user', 'agent', 'system'));--> statement-breakpoint
ALTER TABLE "memory_item" ADD CONSTRAINT "memory_item_active_confirmed_check" CHECK ("memory_item"."status" not in ('active', 'suspended', 'conflicted') or ("memory_item"."confirmed_by" is not null and "memory_item"."confirmed_at" is not null) or "memory_item"."proposed_by_type" = 'system');--> statement-breakpoint
ALTER TABLE "room_event" ADD CONSTRAINT "room_event_type_check" CHECK ("room_event"."type" in ('message.posted', 'reaction.changed', 'member.added', 'member.removed', 'member.promoted', 'member.demoted', 'room.renamed', 'agent.added', 'agent.removed', 'run.state_changed', 'run.dismissed', 'collection.added', 'collection.removed', 'member.suspended', 'member.reinstated', 'approval.requested', 'approval.approved', 'approval.declined', 'approval.expired', 'action.finished', 'approval.cancelled', 'room.archived', 'room.restored', 'agent.suspended', 'agent.reinstated', 'creation.proposed', 'creation.completed', 'creation.declined', 'memory.confirmed', 'memory.admitted', 'memory.contested', 'memory.conflicted', 'memory.superseded', 'memory.retracted', 'memory.erased'));