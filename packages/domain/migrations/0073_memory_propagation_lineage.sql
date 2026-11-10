CREATE TABLE "memory_derivative" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"chain_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "memory_derivative_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "memory_derivative_chain_destination_key" UNIQUE("workspace_id","chain_id","collection_id")
);
--> statement-breakpoint
CREATE TABLE "memory_derivative_version" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"derivative_id" uuid NOT NULL,
	"memory_version_id" uuid NOT NULL,
	"route_id" uuid NOT NULL,
	"parent_version_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "memory_derivative_version_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "memory_derivative_version_source_key" UNIQUE("workspace_id","derivative_id","memory_version_id","route_id")
);
--> statement-breakpoint
CREATE TABLE "memory_propagation_route" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"via_collection_id" uuid,
	"configured_by" uuid NOT NULL,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "memory_propagation_route_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "memory_propagation_route_destination_key" UNIQUE("workspace_id","room_id","collection_id"),
	CONSTRAINT "memory_propagation_route_not_self_check" CHECK ("memory_propagation_route"."via_collection_id" is null or "memory_propagation_route"."via_collection_id" <> "memory_propagation_route"."collection_id")
);
--> statement-breakpoint
ALTER TABLE "memory_derivative" ADD CONSTRAINT "memory_derivative_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_derivative" ADD CONSTRAINT "memory_derivative_workspace_id_room_id_room_workspace_id_id_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_derivative" ADD CONSTRAINT "memory_derivative_workspace_id_chain_id_memory_item_workspace_id_id_fk" FOREIGN KEY ("workspace_id","chain_id") REFERENCES "public"."memory_item"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_derivative" ADD CONSTRAINT "memory_derivative_workspace_id_collection_id_collection_workspace_id_id_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_derivative_version" ADD CONSTRAINT "memory_derivative_version_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_derivative_version" ADD CONSTRAINT "memory_derivative_version_workspace_id_derivative_id_memory_derivative_workspace_id_id_fk" FOREIGN KEY ("workspace_id","derivative_id") REFERENCES "public"."memory_derivative"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_derivative_version" ADD CONSTRAINT "memory_derivative_version_workspace_id_memory_version_id_memory_item_workspace_id_id_fk" FOREIGN KEY ("workspace_id","memory_version_id") REFERENCES "public"."memory_item"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_derivative_version" ADD CONSTRAINT "memory_derivative_version_workspace_id_route_id_memory_propagation_route_workspace_id_id_fk" FOREIGN KEY ("workspace_id","route_id") REFERENCES "public"."memory_propagation_route"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_derivative_version" ADD CONSTRAINT "memory_derivative_version_workspace_id_parent_version_id_memory_derivative_version_workspace_id_id_fk" FOREIGN KEY ("workspace_id","parent_version_id") REFERENCES "public"."memory_derivative_version"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_propagation_route" ADD CONSTRAINT "memory_propagation_route_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_propagation_route" ADD CONSTRAINT "memory_propagation_route_configured_by_user_id_fk" FOREIGN KEY ("configured_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_propagation_route" ADD CONSTRAINT "memory_propagation_route_workspace_id_room_id_room_workspace_id_id_fk" FOREIGN KEY ("workspace_id","room_id") REFERENCES "public"."room"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_propagation_route" ADD CONSTRAINT "memory_propagation_route_workspace_id_collection_id_collection_workspace_id_id_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_propagation_route" ADD CONSTRAINT "memory_propagation_route_workspace_id_via_collection_id_collection_workspace_id_id_fk" FOREIGN KEY ("workspace_id","via_collection_id") REFERENCES "public"."collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;