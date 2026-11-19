import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canArchiveRoom, canRestoreRoom, type RoomArchiveFacts } from "./can-archive-room.ts";

const actor: AuthContext = { userId: "u1", workspaceId: "w1", role: "member" };
const admin = { role: "admin", status: "active" } as const;
const member = { role: "member", status: "active" } as const;
const facts = (overrides: Partial<RoomArchiveFacts>): RoomArchiveFacts => ({
  membership: null,
  workspaceRole: null,
  isDefault: false,
  kind: "room" as const,
  ...overrides,
});

// fails if: someone other than an active admin of the Room or an Owner of the workspace archives it, or anyone archives
// the default Room (#439, decision 4 of epic #437) or a personal conversation (ADR-0086)
it.each<{ name: string; facts: RoomArchiveFacts; expected: boolean }>([
  { name: "an active admin", facts: facts({ membership: admin }), expected: true },
  { name: "an Owner outside the Room", facts: facts({ workspaceRole: "owner" }), expected: true },
  {
    name: "an Owner who is a member of the Room",
    facts: facts({ membership: member, workspaceRole: "owner" }),
    expected: true,
  },
  { name: "an active member", facts: facts({ membership: member, workspaceRole: "member" }), expected: false },
  {
    name: "a suspended admin (#304)",
    facts: facts({ membership: { role: "admin", status: "suspended" }, workspaceRole: "member" }),
    expected: false,
  },
  { name: "a member of the workspace outside the Room", facts: facts({ workspaceRole: "member" }), expected: false },
  { name: "someone who left the workspace", facts: facts({}), expected: false },
  {
    name: "an active admin, of the default Room",
    facts: facts({ membership: admin, isDefault: true }),
    expected: false,
  },
  { name: "an Owner, of the default Room", facts: facts({ workspaceRole: "owner", isDefault: true }), expected: false },
  // ADR-0086: the owner of a personal conversation, an Owner of the workspace too, deletes it and never archives it.
  {
    name: "the owner of a personal conversation, an Owner of the workspace",
    facts: facts({ membership: member, workspaceRole: "owner", kind: "personal" as const }),
    expected: false,
  },
])("archive, $name: $expected", ({ facts: given, expected }) => {
  expect(canArchiveRoom(actor, given)).toBe(expected);
});

// fails if: someone other than an active admin of the Room restores it; the Owner does not (decision 4 of epic #437)
it.each<{ name: string; facts: RoomArchiveFacts; expected: boolean }>([
  { name: "an active admin", facts: facts({ membership: admin }), expected: true },
  { name: "an Owner outside the Room", facts: facts({ workspaceRole: "owner" }), expected: false },
  {
    name: "an Owner who is a member of the Room",
    facts: facts({ membership: member, workspaceRole: "owner" }),
    expected: false,
  },
  { name: "an active member", facts: facts({ membership: member }), expected: false },
  {
    name: "a suspended admin (#304)",
    facts: facts({ membership: { role: "admin", status: "suspended" } }),
    expected: false,
  },
])("restore, $name: $expected", ({ facts: given, expected }) => {
  expect(canRestoreRoom(actor, given)).toBe(expected);
});
