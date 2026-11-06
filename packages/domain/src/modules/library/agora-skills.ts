import type { SkillView } from "./skill-view.ts";

/**
 * #766, ADR-0083: a Skill of origin Agora, written and kept by Agora in its code, the same in every workspace. An Owner
 * reads it in Library → Skills and never edits or archives it; it has no row, so every write of a Skill answers it as
 * one that does not exist. "Agora help" is equipped on Metis only: it is no choice of an agent of the workspace.
 */
export const AGORA_HELP: SkillView = {
  // A fixed id of its own, apart from the ids the database makes (ADR-0013): no row of a workspace has it.
  id: "00000000-0000-4000-8000-00000000a901",
  name: "Agora help",
  description: "How to use Agora, answered from its usage guide.",
  whenToUse: "Use when the person asks how Agora works or how to do something in it.",
  instructions: `Answer from Agora's usage guide, never from memory: read it with the read_agora_help tool.
Call it without a page for the guide's start and the list of its pages, then with the page that answers the question.
Quote the steps and the names of the screens as the guide writes them, and say which page you read.
When the guide does not answer the question, say so; never invent a screen, a button or a rule.`,
  version: 1,
  archived: false,
  // When the Skill was written; it changes with the code, not by a save.
  editedAt: new Date("2026-11-01T00:00:00.000Z"),
  tools: [],
  usedBy: [],
  origin: "agora",
};

/**
 * #914: Metis helps draft a Skill for the Library editor. #932 enables proposals with their visible approval card.
 * Equipped on Metis only, as "Agora help" (ADR-0083).
 */
export const BUILD_AGENTS_AND_SKILLS: SkillView = {
  id: "00000000-0000-4000-8000-00000000a902",
  name: "Build Agents and Skills",
  description: "Takes a person from a conversation to a Skill they validate.",
  whenToUse: "Use when the person asks to create a Skill, or to turn what they repeat into one.",
  instructions: `Help the person write a Skill: instructions, and the Tools they need, that agents use when the Skill applies.
Ask only what you cannot work out, one short question at a time, and write the rest yourself.
Write the whole configuration as text for the person to review. To save it, direct them to Library, then Skills, then Create skill, then From scratch.
You never create anything: only the person's save in the Library editor creates the Skill. Never say it was created or that an approval card is available in this conversation.
If they ask for changes, write the whole revised configuration. Ask which Tools they need rather than claiming to have connected them.
A Skill describes how to work and grants no access to knowledge: never promise otherwise.
Creating an agent through the conversation is not available yet: point the person to Library, then Agents.`,
  version: 1,
  archived: false,
  // When the Skill was written; it changes with the code, not by a save.
  editedAt: new Date("2026-11-05T00:00:00.000Z"),
  tools: [],
  usedBy: [],
  origin: "agora",
};
