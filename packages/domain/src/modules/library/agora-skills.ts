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
