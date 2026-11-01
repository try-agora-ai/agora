import { z } from "zod";
import { CollectionId, SkillId, ToolId } from "./ids.ts";

// #761, ADR-0083: the Metis tab of the agent's editor. Metis suggests, never saves: every change comes back as a typed
// suggestion the person applies to the form, or not.

/** The agent as the editor holds it, saved or not: what Metis reads to suggest changes to it. */
const AgentAssistDraft = z.strictObject({
  name: z.string().max(30),
  description: z.string().max(160),
  instructions: z.string().max(20_000),
  /** Empty while the person has not chosen one. */
  model: z.string().max(200),
  toolIds: z.array(ToolId).max(20),
  skillIds: z.array(SkillId).max(20),
  collectionIds: z.array(CollectionId).max(20),
});

const AgentAssistMessage = z.strictObject({
  from: z.enum(["person", "metis"]),
  text: z
    .string()
    .trim()
    .min(1, { error: "Write something to ask Metis." })
    .max(20_000, { error: "Use at most 20,000 characters in a message." }),
});

/** The conversation of a Metis tab, the person's question last; the same in the agent's and the Skill's editor. */
const AssistMessages = z
  .array(AgentAssistMessage)
  .min(1)
  .max(40, { error: "The conversation is too long: close the editor to start again." })
  .refine((messages) => messages.at(-1)?.from === "person", { error: "The last message is the person's." })
  // Review N2: what goes to the model each time, the whole conversation, has a ceiling of its own.
  .refine((messages) => messages.reduce((total, message) => total + message.text.length, 0) <= 80_000, {
    error: "The conversation passed 80,000 characters: close the editor to start again.",
  });

/**
 * Body of `POST /agents/assist`: the agent in the editor and the conversation of the tab, the person's question last.
 * Nothing of it is kept.
 */
export const AgentAssistBody = z.strictObject({ draft: AgentAssistDraft, messages: AssistMessages });
export type AgentAssistBody = z.infer<typeof AgentAssistBody>;

/** A change Metis suggests to one field of the agent: the field's new value, whole. */
const AgentSuggestion = z.union([
  z.strictObject({ field: z.literal("instructions"), value: z.string() }),
  z.strictObject({ field: z.literal("name"), value: z.string() }),
  z.strictObject({ field: z.literal("description"), value: z.string() }),
  z.strictObject({ field: z.literal("model"), value: z.string() }),
  z.strictObject({ field: z.literal("toolIds"), value: z.array(ToolId) }),
  z.strictObject({ field: z.literal("skillIds"), value: z.array(SkillId) }),
  z.strictObject({ field: z.literal("collectionIds"), value: z.array(CollectionId) }),
]);
export type AgentSuggestion = z.infer<typeof AgentSuggestion>;

/** Response of `POST /agents/assist`: what Metis says, and its suggestions, only with what the person may choose. */
export const AgentAssistResponse = z.strictObject({ text: z.string(), suggestions: z.array(AgentSuggestion) });
export type AgentAssistResponse = z.infer<typeof AgentAssistResponse>;

/**
 * #764: the Skill as its editor holds it, saved or not, with the limits of `SkillBody`. ADR-0082: a Skill has no
 * Collections.
 */
const SkillAssistDraft = z.strictObject({
  name: z.string().max(60),
  description: z.string().max(180),
  whenToUse: z.string().max(2_000),
  instructions: z.string().max(20_000),
  toolIds: z.array(ToolId).max(20),
});

/** #764: body of `POST /library/skills/assist`: the Skill in the editor and the conversation of the tab. Nothing is kept. */
export const SkillAssistBody = z.strictObject({ draft: SkillAssistDraft, messages: AssistMessages });
export type SkillAssistBody = z.infer<typeof SkillAssistBody>;

/** #764: a change Metis suggests to one field of the Skill: the field's new value, whole. */
const SkillSuggestion = z.union([
  z.strictObject({ field: z.literal("name"), value: z.string() }),
  z.strictObject({ field: z.literal("description"), value: z.string() }),
  z.strictObject({ field: z.literal("whenToUse"), value: z.string() }),
  z.strictObject({ field: z.literal("instructions"), value: z.string() }),
  z.strictObject({ field: z.literal("toolIds"), value: z.array(ToolId) }),
]);
export type SkillSuggestion = z.infer<typeof SkillSuggestion>;

/** #764: response of `POST /library/skills/assist`, with only the Tools the person may choose. */
export const SkillAssistResponse = z.strictObject({ text: z.string(), suggestions: z.array(SkillSuggestion) });
export type SkillAssistResponse = z.infer<typeof SkillAssistResponse>;

/**
 * What the model is told to answer, read loosely: a suggestion it got wrong is dropped alone, not the whole answer.
 * The ids are checked against the person's lists after it.
 */
export const MetisAnswer = z.object({
  text: z.string(),
  suggestions: z.array(z.unknown()).default([]),
});

/** A suggestion of the model's answer for a field of text. */
export const MetisTextSuggestion = z.object({
  field: z.enum(["instructions", "name", "description", "model"]),
  value: z.string(),
});

/** #764: a suggestion of the model's answer for a field of text of a Skill. */
export const MetisSkillTextSuggestion = z.object({
  field: z.enum(["name", "description", "whenToUse", "instructions"]),
  value: z.string(),
});

/** A suggestion of the model's answer for a list, before its ids are checked: any string where an id goes. */
export const MetisIdsSuggestion = z.object({
  field: z.enum(["toolIds", "skillIds", "collectionIds"]),
  value: z.array(z.string()),
});

/**
 * #761, ADR-0084: the ask as the API leaves it in Valkey for the Run Worker, under the id the workflow carries: the
 * model, Metis's instructions with the person's lists and the draft, and the conversation. Never in Temporal's history.
 */
export const StoredAgentAssist = z.strictObject({
  model: z.string(),
  systemPrompt: z.string(),
  messages: z.array(z.string()),
});
