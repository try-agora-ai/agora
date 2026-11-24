import { expect, it } from "vitest";
import { showsCreditBand } from "./workspace-role.ts";

// fails if: the band of the cycle's credits (ADR-0160) shows below 100% outside Manage, to a Manager below 100%, to a
// member, or misses 100% anywhere for an Owner or a Manager
it.each([
  [null, "owner", true, false],
  [50, "owner", false, false],
  [50, "owner", true, true],
  [80, "owner", true, true],
  [80, "owner", false, false],
  [100, "owner", false, true],
  [50, "manager", true, false],
  [80, "manager", true, false],
  [100, "manager", false, true],
  [100, "manager", true, true],
  [100, "member", false, false],
  [80, "member", true, false],
] as const)("at %s%%, a %s in Manage (%s) sees the band: %s", (threshold, role, inManage, shows) => {
  expect(showsCreditBand(threshold, role, inManage)).toBe(shows);
});
