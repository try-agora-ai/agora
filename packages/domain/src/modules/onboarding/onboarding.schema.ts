import { pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { workspace } from "../identity/index.ts";

/**
 * The first-run setup of a workspace (launch pack, ADR-0121): one row, written with the workspace by
 * `createWorkspaceWithOnboarding`. A workspace created before it has none, and shows neither the steps nor the
 * checklist. Each step is done by its column or by the workspace's own data (`getOnboarding`), never by the browser.
 */
export const workspaceOnboarding = pgTable(
  "workspace_onboarding",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    /** What the company does, in the Owner's words; `null` while unanswered or skipped. */
    companyDescription: text("company_description"),
    /** When the company step was answered or skipped. */
    companyAnsweredAt: timestamp("company_answered_at", { withTimezone: true }),
    /** The id of the team template applied (`TEAM_TEMPLATES`), `scratch` for none. */
    teamTemplate: text("team_template"),
    teamChosenAt: timestamp("team_chosen_at", { withTimezone: true }),
    /** When the Owner left the optional invite step, with or without inviting. */
    inviteStepDoneAt: timestamp("invite_step_done_at", { withTimezone: true }),
    checklistDismissedAt: timestamp("checklist_dismissed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("workspace_onboarding_workspace_id_key").on(table.workspaceId)],
);
