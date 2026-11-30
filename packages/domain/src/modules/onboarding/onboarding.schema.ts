import type { CompanyArea } from "@agora/contracts";
import { sql } from "drizzle-orm";
import { check, foreignKey, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { workspace, workspaceMember } from "../identity/index.ts";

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
    /** #1412 (ADR-0172): the company's area, one of `COMPANY_AREAS`; `null` while unanswered or skipped. */
    companyArea: text("company_area").$type<CompanyArea>(),
    /** The id of the team template applied (`TEAM_TEMPLATES`), `scratch` for none. */
    teamTemplate: text("team_template"),
    teamChosenAt: timestamp("team_chosen_at", { withTimezone: true }),
    /** When the Owner left the optional invite step, with or without inviting. */
    inviteStepDoneAt: timestamp("invite_step_done_at", { withTimezone: true }),
    /** #1412 (ADR-0172): when the Owner skipped the knowledge step; a file, a knowledge Connection or a Tool also does it. */
    knowledgeStepDoneAt: timestamp("knowledge_step_done_at", { withTimezone: true }),
    /**
     * #1412 (ADR-0172): when the Owner left the plan step, on the Trial or after the checkout: only this ends it, since
     * coming back from the checkout proves no payment, and only the provider's webhook changes the plan.
     */
    planStepDoneAt: timestamp("plan_step_done_at", { withTimezone: true }),
    checklistDismissedAt: timestamp("checklist_dismissed_at", { withTimezone: true }),
    /** #1414 (ADR-0174): when the first value was signalled: the first Run a person asked for that was answered. */
    firstValueAt: timestamp("first_value_at", { withTimezone: true }),
    /**
     * #1414 (ADR-0174): when the sweep first saw a usable source (a Tool or a knowledge Connection) within the first 7
     * days: "activated" decided in the day after them counts the source by this, not by what there is then.
     */
    sourceSeenAt: timestamp("source_seen_at", { withTimezone: true }),
    /** #1414 (ADR-0174): when the workspace was signalled activated, once (`isActivated`). */
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("workspace_onboarding_workspace_id_key").on(table.workspaceId),
    check(
      "workspace_onboarding_company_area_check",
      sql`${table.companyArea} is null or ${table.companyArea} in ('support', 'sales', 'marketing', 'operations', 'product', 'engineering', 'other')`,
    ),
  ],
);

/** #1414 (ADR-0174): the lifecycle emails to a workspace's Owners; the closed list `lifecycle_email_kind_check` repeats. */
export const LIFECYCLE_EMAIL_KINDS = [
  "welcome",
  "first_task_nudge",
  "invite_nudge",
  "trial_ending_5_days",
  "trial_ending_1_day",
  "trial_ended",
] as const;
export type LifecycleEmailKind = (typeof LIFECYCLE_EMAIL_KINDS)[number];

/** What came of a lifecycle email to one Owner: sent, not sent (no provider) or failed (the provider refused it). */
export const LIFECYCLE_EMAIL_OUTCOMES = ["sent", "not_sent", "failed"] as const;
export type LifecycleEmailOutcome = (typeof LIFECYCLE_EMAIL_OUTCOMES)[number];

/**
 * #1414 (ADR-0174): each lifecycle email an Owner of a workspace got, once per kind and Owner. The sweep writes the row
 * before it sends, with `ON CONFLICT DO NOTHING`: only the sweep that wrote it sends, so two sweeps at once send one
 * email, and an email is never tried again. Never the address nor the text.
 */
export const lifecycleEmail = pgTable(
  "lifecycle_email",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    /** The Owner it went to. */
    userId: uuid("user_id").notNull(),
    kind: text("kind").$type<LifecycleEmailKind>().notNull(),
    /** `null` while the sweep that wrote it is sending. */
    outcome: text("outcome").$type<LifecycleEmailOutcome>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "lifecycle_email_user_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMember.workspaceId, workspaceMember.userId],
    }).onDelete("cascade"),
    uniqueIndex("lifecycle_email_workspace_id_kind_user_id_key").on(table.workspaceId, table.kind, table.userId),
    check(
      "lifecycle_email_kind_check",
      sql`${table.kind} in ('welcome', 'first_task_nudge', 'invite_nudge', 'trial_ending_5_days', 'trial_ending_1_day', 'trial_ended')`,
    ),
    check(
      "lifecycle_email_outcome_check",
      sql`${table.outcome} is null or ${table.outcome} in ('sent', 'not_sent', 'failed')`,
    ),
  ],
);
