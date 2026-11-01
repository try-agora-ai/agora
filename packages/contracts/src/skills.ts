import { z } from "zod";
import { AgentId, SkillId, ToolId } from "./ids.ts";

// #644: the Skills of the workspace, Library → Skills: instructions and resources an Owner writes once and agents use.

const ids = <T extends z.ZodType<string>>(id: T, what: string) =>
  z
    .array(id)
    .max(20, { error: `Choose at most 20 ${what}.` })
    .refine((list) => new Set(list).size === list.length, { error: `Choose each of the ${what} once.` });

/**
 * Body of `POST /library/skills` and `PUT /library/skills/:skillId`: every field, also the unchanged ones. The lengths
 * follow the prototype's editor (`skills-library.tsx`). The API refuses a Tool that is not an active one of the
 * workspace. ADR-0082: a Skill has no Collections; the knowledge is the agent's.
 */
export const SkillBody = z.strictObject({
  name: z
    .string()
    .refine((name) => !/[\r\n\u2028\u2029]/.test(name), { error: "The name cannot contain line breaks." })
    .trim()
    .min(1, { error: "Enter a name for the skill." })
    .max(60, { error: "Use at most 60 characters." }),
  description: z.string().trim().max(180, { error: "Use at most 180 characters." }),
  whenToUse: z
    .string()
    .trim()
    .min(1, { error: "Say when to use the skill." })
    .max(2_000, { error: "Use at most 2,000 characters." }),
  instructions: z
    .string()
    .trim()
    .min(1, { error: "Enter the instructions." })
    .max(20_000, { error: "Use at most 20,000 characters." }),
  toolIds: ids(ToolId, "Tools"),
});
export type SkillBody = z.infer<typeof SkillBody>;

/** The Skill of the routes under `/library/skills/:skillId`. */
export const SkillParam = z.strictObject({ skillId: SkillId });

/** A Skill, as an Owner sees it in Library → Skills. */
export const SkillResponse = z.strictObject({
  id: SkillId,
  name: z.string(),
  description: z.string(),
  whenToUse: z.string(),
  instructions: z.string(),
  /** The number of the current version: 1 when created, one more on each saved change. */
  version: z.number().int().positive(),
  archived: z.boolean(),
  editedAt: z.iso.datetime(),
  /** The active Tools of the current version; a retired one is no longer shown. */
  tools: z.array(z.strictObject({ id: ToolId, name: z.string() })),
  /** "Used by": the agents whose current version uses it. */
  usedBy: z.array(z.strictObject({ id: AgentId, name: z.string(), archived: z.boolean() })),
  /**
   * #766, ADR-0083: written by the workspace's Owners, or by Agora in its code ("Agora help"), which an Owner reads and
   * never edits nor archives. The default reads an answer of an API from before #766, while the web and the API are
   * deployed apart.
   */
  origin: z.enum(["workspace", "agora"]).default("workspace"),
});
export type SkillResponse = z.infer<typeof SkillResponse>;

/** Response of `GET /library/skills`: every Skill, archived ones included, by name. */
export const SkillListResponse = z.strictObject({ skills: z.array(SkillResponse) });
export type SkillListResponse = z.infer<typeof SkillListResponse>;
