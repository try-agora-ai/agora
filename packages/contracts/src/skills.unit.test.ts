import { expect, it } from "vitest";
import { SkillResponse } from "./skills.ts";

// #766, ADR-0083: a Skill is the workspace's or Agora's, and an answer from before #766 reads as the workspace's.

const skill = {
  id: "skill_00000000-0000-4000-8000-00000000a901",
  name: "Agora help",
  description: "",
  whenToUse: "",
  instructions: "",
  version: 1,
  archived: false,
  editedAt: "2026-11-01T00:00:00.000Z",
  tools: [],
  usedBy: [],
};

// fails if: either origin is refused, another is taken, or an answer without one does not read as the workspace's
it.each([
  ["agora", "agora"],
  ["workspace", "workspace"],
  [undefined, "workspace"],
] as const)("an origin of %s reads as %s", (origin, read) => {
  expect(SkillResponse.parse({ ...skill, ...(origin === undefined ? {} : { origin }) }).origin).toBe(read);
});

// fails if: an origin other than the workspace's and Agora's is taken
it.each(["system", "", "Agora"])("an origin of %j is refused", (origin) => {
  expect(SkillResponse.safeParse({ ...skill, origin }).success).toBe(false);
});
