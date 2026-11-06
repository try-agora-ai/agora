import { z } from "zod";
import { ProposalId, RoomId, SkillId, ToolId } from "./ids.ts";
import { SkillBody, SkillResponse } from "./skills.ts";

// #848, the ADR that amends ADR-0083: what Metis proposes to create in a personal conversation, as its log keeps it.

/** A Skill as Metis proposed it, its Tools with their names when proposed: the card names them without reading more. */
const ProposedSkill = z.lazy(() =>
  z.strictObject({
    kind: z.literal("skill"),
    name: z.string(),
    description: z.string(),
    whenToUse: z.string(),
    instructions: z.string(),
    tools: z.array(z.strictObject({ id: ToolId, name: z.string() })),
  }),
);

export const ProposedItem = z.discriminatedUnion("kind", [ProposedSkill]);
export type ProposedItem = z.infer<typeof ProposedItem>;

/**
 * What Metis asks to propose, for a Skill: its fields as `SkillBody` takes them, but the Tools, bare ids here: one
 * outside the person's list is dropped, not refused (ADR-0083).
 */
export const ProposalDraft = z.lazy(() =>
  z.discriminatedUnion("kind", [
    SkillBody.extend({
      kind: z.literal("skill"),
      toolIds: z.array(z.string()).max(100),
    }),
  ]),
);

/** What a proposal became, with its name when created. */
export const CreatedItem = z.lazy(() =>
  z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("skill"), id: SkillId, name: z.string() })]),
);

/** The conversation and the proposal of the routes under `/conversations/:conversationId/proposals/:proposalId`. */
export const ProposalParam = z.strictObject({ conversationId: RoomId, proposalId: ProposalId });

/**
 * Body of `POST …/accept`. Create sends nothing and creates what was proposed; the editor sends what the person saved
 * there. Either way the server checks it again, as any other creation.
 */
export const AcceptProposalBody = z.strictObject({ skill: SkillBody.optional() });
export type AcceptProposalBody = z.infer<typeof AcceptProposalBody>;

/** Response of `POST …/accept`: the item the proposal created, also when a resend finds it created. */
export const AcceptedProposal = z.lazy(() =>
  z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("skill"), skill: SkillResponse })]),
);
export type AcceptedProposal = z.infer<typeof AcceptedProposal>;
