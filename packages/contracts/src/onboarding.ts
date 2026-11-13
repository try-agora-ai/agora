import { z } from "zod";
import { AgentId, RoomId } from "./ids.ts";

// Launch pack (ADR-0117): the first run of a new workspace, its checklist and the team templates.

/** The step the first run is at, read from the workspace's data; `done` once company, team and invite are answered. */
const OnboardingStep = z.enum(["company", "team", "invite", "done"]);

/** A row of the first-run checklist; each is done by the workspace's own data. */
export const ChecklistItemId = z.enum(["team", "tool", "knowledge", "invite", "ask"]);
export type ChecklistItemId = z.infer<typeof ChecklistItemId>;

/** Response of `GET /onboarding` and of each change of it; only an Owner reads it, anyone else gets 404. */
export const OnboardingResponse = z.strictObject({
  step: OnboardingStep,
  companyDescription: z.string().nullable(),
  teamTemplate: z.string().nullable(),
  checklist: z.strictObject({
    dismissed: z.boolean(),
    items: z.array(z.strictObject({ id: ChecklistItemId, done: z.boolean() })),
  }),
});
export type OnboardingResponse = z.infer<typeof OnboardingResponse>;

/** Body of `PUT /onboarding/company`: what the company does, in a sentence or two; `null` skips the step. */
export const CompanyStepBody = z.strictObject({
  description: z
    .string()
    .refine((text) => !/[\r\n\u2028\u2029]/.test(text), { error: "Write it on one line." })
    .trim()
    .max(300, { error: "Use at most 300 characters." })
    .nullable(),
});
export type CompanyStepBody = z.infer<typeof CompanyStepBody>;

const TeamTemplate = z.strictObject({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  /** A Lucide icon's name. */
  icon: z.string(),
  agents: z.array(z.strictObject({ name: z.string(), description: z.string(), icon: z.string() })),
});

/** Response of `GET /team-templates`: the catalog, and whether the person may apply one (Governance, #948). */
export const TeamTemplateListResponse = z.strictObject({ templates: z.array(TeamTemplate), canCreate: z.boolean() });
export type TeamTemplateListResponse = z.infer<typeof TeamTemplateListResponse>;

export const TeamTemplateParam = z.strictObject({ templateId: z.string().min(1).max(40) });

/**
 * Response of `POST /team-templates/:templateId/team`: the agents of the team; `roomId` is the default Room they were
 * put in, `null` when the person is not its admin (they stay in the catalog).
 */
export const CreatedTeamResponse = z.strictObject({
  agents: z.array(z.strictObject({ id: AgentId, name: z.string() })),
  roomId: RoomId.nullable(),
});
export type CreatedTeamResponse = z.infer<typeof CreatedTeamResponse>;
