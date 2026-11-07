import { expect, it } from "vitest";
import { SignInQuery, WorkspaceRole } from "./identity.ts";

// fails if: a returnTo that a browser resolves to another site gets through
it.each([
  { name: "another site", returnTo: "https://evil.example/" },
  { name: "a scheme without slashes", returnTo: "https:evil.example" },
  { name: "a protocol-relative address", returnTo: "//evil.example" },
  { name: "a backslash address", returnTo: "/\\evil.example" },
  { name: "a tab between the slashes", returnTo: "/\t/evil.example" },
  { name: "a newline between the slashes", returnTo: "/\n/evil.example" },
  { name: "a carriage return between the slashes", returnTo: "/\r/evil.example" },
  { name: "a backslash after a path", returnTo: "/rooms\\..\\\\evil.example" },
  { name: "a null character", returnTo: "/\u0000/evil.example" },
])("a returnTo with $name is refused", ({ returnTo }) => {
  expect(SignInQuery.safeParse({ returnTo }).success).toBe(false);
});

// fails if: the check refuses the pages of the web the login goes back to
it.each(["/", "/rooms/room_1", "/rooms?tab=members#top", "/a//b"])("the path %s is accepted", (returnTo) => {
  expect(SignInQuery.safeParse({ returnTo }).success).toBe(true);
});

// fails if: a role of the workspace is lost, or one nobody decided is accepted (ADR-0107)
it("the workspace's roles are Owner, Manager and member, and nothing else", () => {
  expect(WorkspaceRole.options).toEqual(["owner", "manager", "member"]);
  for (const role of ["owner", "manager", "member"]) expect(WorkspaceRole.parse(role)).toBe(role);
  for (const role of ["admin", "", "Manager"]) expect(WorkspaceRole.safeParse(role).success).toBe(false);
});
