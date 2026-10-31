CREATE TABLE "run_tool_call" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"tool_id" uuid,
	"operation" text,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"position" bigint GENERATED ALWAYS AS IDENTITY (sequence name "run_tool_call_position_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	CONSTRAINT "run_tool_call_kind_check" CHECK ("run_tool_call"."kind" in ('search', 'operation', 'wait')),
	CONSTRAINT "run_tool_call_operation_check" CHECK (("run_tool_call"."kind" = 'operation') = ("run_tool_call"."tool_id" is not null) and ("run_tool_call"."tool_id" is null) = ("run_tool_call"."operation" is null))
);
--> statement-breakpoint
ALTER TABLE "run_tool_call" ADD CONSTRAINT "run_tool_call_run_fk" FOREIGN KEY ("workspace_id","run_id") REFERENCES "public"."run"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_tool_call" ADD CONSTRAINT "run_tool_call_tool_fk" FOREIGN KEY ("workspace_id","tool_id") REFERENCES "public"."tool"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_tool_call_workspace_id_run_id_idx" ON "run_tool_call" USING btree ("workspace_id","run_id");