import { z } from "zod";
import { GroupId } from "./ids.ts";

// Manage → Governance (#948, #996): the workspace's rules, which only Owners read and change.

/**
 * "Who can create agents" and "Who can create Skills": `everyone`, the default of a new workspace; `owners`; or
 * `groups`, the Owners and the people of the groups chosen. For agents, `owners` and `groups` also let a member an
 * Owner allowed in People ("Allow creating agents").
 */
const CreationRule = z.enum(["everyone", "owners", "groups"]);

/** An option as saved: the groups named only, and at least one, when the rule is `groups`. */
const CreationChoice = z
  .strictObject({ rule: CreationRule, groupIds: z.array(GroupId).max(100) })
  .refine((choice) => (choice.rule === "groups") === choice.groupIds.length > 0, {
    error: "Choose at least one group for Groups, and none for the other choices.",
    path: ["groupIds"],
  });

/** Body of `PUT /governance`: the options that change, one at least; an option left out stays as it is. */
export const GovernanceBody = z
  .strictObject({ agentCreation: CreationChoice.optional(), skillCreation: CreationChoice.optional() })
  .refine((body) => body.agentCreation !== undefined || body.skillCreation !== undefined, {
    error: "Change at least one option.",
  });
export type GovernanceBody = z.infer<typeof GovernanceBody>;

/** An option as read: with `groups`, the active groups chosen, by name. */
const CreationOption = z.strictObject({
  rule: CreationRule,
  groups: z.array(z.strictObject({ id: GroupId, name: z.string() })),
});

/** Response of `GET /governance` and `PUT /governance`. */
export const GovernanceResponse = z.strictObject({ agentCreation: CreationOption, skillCreation: CreationOption });
export type GovernanceResponse = z.infer<typeof GovernanceResponse>;
