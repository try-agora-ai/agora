import { expect, it } from "vitest";
import { canCreateSkill, canManageSkills, type SkillCreatorFacts } from "./can-manage-skills.ts";

const ADA = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const GRACE = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5";

const owner: SkillCreatorFacts = { userId: ADA, role: "owner", skillCreation: "owners", inSkillGroup: false };
const member: SkillCreatorFacts = { userId: ADA, role: "member", skillCreation: "owners", inSkillGroup: false };
const everyone: SkillCreatorFacts = { ...member, skillCreation: "everyone" };
const inGroup: SkillCreatorFacts = { ...member, skillCreation: "groups", inSkillGroup: true };
const outOfGroup: SkillCreatorFacts = { ...member, skillCreation: "groups" };

// fails if: "Who can create Skills" (#996) is ignored, or a role or a group gives the right it should not
it.each([
  { name: "an Owner, with Owners only", person: owner, expected: true },
  { name: "an Owner out of the chosen groups", person: { ...outOfGroup, role: "owner" as const }, expected: true },
  { name: "a member, with Owners only", person: member, expected: false },
  { name: "a Manager, with Owners only (ADR-0107)", person: { ...member, role: "manager" as const }, expected: false },
  { name: "a member, with Everyone", person: everyone, expected: true },
  { name: "a member of a chosen group", person: inGroup, expected: true },
  { name: "a member out of the chosen groups", person: outOfGroup, expected: false },
  {
    name: "a member of a group, with Owners only",
    person: { ...inGroup, skillCreation: "owners" as const },
    expected: false,
  },
])("creating a Skill, $name: $expected", ({ person, expected }) => {
  expect(canCreateSkill(person)).toBe(expected);
  expect(canManageSkills(person)).toBe(expected);
});

// fails if: a member changes a Skill someone else created, or keeps changing theirs after losing the right
it.each([
  { name: "an Owner, on a Skill someone else created", person: owner, createdBy: GRACE, expected: true },
  { name: "a member with Everyone, on their own Skill", person: everyone, createdBy: ADA, expected: true },
  { name: "a member with Everyone, on someone else's Skill", person: everyone, createdBy: GRACE, expected: false },
  { name: "a member of a chosen group, on their own Skill", person: inGroup, createdBy: ADA, expected: true },
  { name: "the creator, out of the chosen groups", person: outOfGroup, createdBy: ADA, expected: false },
  { name: "the creator, with Owners only", person: member, createdBy: ADA, expected: false },
])("changing a Skill, $name: $expected", ({ person, createdBy, expected }) => {
  expect(canManageSkills(person, { createdBy })).toBe(expected);
});
