import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canSeePersonPhoto } from "./can-see-person-photo.ts";

// ADR-0137: a person's photo is seen by the active people of the workspace the person is active in, themself included.

const ana: AuthContext = { userId: "u-ana", workspaceId: "w1", role: "member" };
const owner: AuthContext = { userId: "u-owner", workspaceId: "w1", role: "owner" };

// fails if: the photo shows outside the person's workspace or of someone removed, or stops showing inside it
it.each<{
  name: string;
  actor: AuthContext;
  person: { userId: string; workspaceId: string | null };
  expected: boolean;
}>([
  { name: "a member sees another's", actor: ana, person: { userId: "u-bea", workspaceId: "w1" }, expected: true },
  { name: "an Owner sees a member's", actor: owner, person: { userId: "u-ana", workspaceId: "w1" }, expected: true },
  { name: "a person sees their own", actor: ana, person: { userId: "u-ana", workspaceId: "w1" }, expected: true },
  { name: "another workspace's", actor: ana, person: { userId: "u-lin", workspaceId: "w2" }, expected: false },
  { name: "someone removed", actor: owner, person: { userId: "u-bea", workspaceId: null }, expected: false },
])("$name: $expected", ({ actor, person, expected }) => {
  expect(canSeePersonPhoto(actor, person)).toBe(expected);
});
