import { eq } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { AuthContext } from "../auth-context.ts";

/** The filter every query on workspace data carries: one workspace never reads another. */
export const inWorkspace = (workspaceColumn: PgColumn, auth: AuthContext) => eq(workspaceColumn, auth.workspaceId);
