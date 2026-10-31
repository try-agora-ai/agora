import { expect, it } from "vitest";
import { canConnectOwnToolAccount } from "./can-connect-own-tool-account.ts";

const personal = { status: "active" as const, accountMode: "personal" as const, inAudience: true };

// fails if: someone outside the workspace or the Tool's audience connects an account, a shared or retired Tool takes a
// personal one, or a member of the audience is refused (#624, ADR-0078)
it.each([
  { name: "a member in the audience", role: "member" as const, tool: personal, expected: true },
  { name: "an Owner in the audience", role: "owner" as const, tool: personal, expected: true },
  { name: "a person no longer in the workspace", role: null, tool: personal, expected: false },
  {
    name: "a member outside the audience",
    role: "member" as const,
    tool: { ...personal, inAudience: false },
    expected: false,
  },
  {
    name: "a shared Tool",
    role: "member" as const,
    tool: { ...personal, accountMode: "shared" as const },
    expected: false,
  },
  {
    name: "a retired Tool",
    role: "member" as const,
    tool: { ...personal, status: "retired" as const },
    expected: false,
  },
])("connecting their own account, $name: $expected", ({ role, tool, expected }) => {
  expect(canConnectOwnToolAccount({ role }, tool)).toBe(expected);
});
