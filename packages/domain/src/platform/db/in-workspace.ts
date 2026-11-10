import { eq } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { WorkspaceScope } from "../auth-context.ts";

/** The filter every query on workspace data carries: one workspace never reads another. */
export const inWorkspace = (workspaceColumn: PgColumn, auth: WorkspaceScope) => eq(workspaceColumn, auth.workspaceId);
