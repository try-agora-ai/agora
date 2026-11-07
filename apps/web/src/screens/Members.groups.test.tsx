import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, USER, WORKSPACE } from "@/testing/render-app.tsx";

// #961 (ADR-0105, ADR-0107): Manage → People → Groups, for Owners and Managers.

const BRUNO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const DIEGO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";
const SALES = "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const DESIGN = "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2";

type Role = "owner" | "manager" | "member";
const person = (userId: string, name: string, role: Role) => ({
  userId,
  name,
  email: `${name.split(" ")[0]?.toLowerCase()}@acme.com`,
  role,
  canCreateAgents: false,
});
const PEOPLE = {
  status: 200,
  body: {
    members: [
      person(USER.id, USER.name, "owner"),
      person(BRUNO, "Bruno Lima", "manager"),
      person(DIEGO, "Diego Rocha", "member"),
    ],
    invites: [],
  },
};
const group = (id: string, name: string, members: Array<{ id: string; name: string }>) => ({
  id,
  name,
  createdAt: "2026-11-07T10:00:00.000Z",
  members,
});
const sales = group(SALES, "Sales", [
  { id: BRUNO, name: "Bruno Lima" },
  { id: DIEGO, name: "Diego Rocha" },
]);
const design = group(DESIGN, "Design", []);
const GROUPS = { status: 200, body: { groups: [sales, design] } };

const PATH = "/manage/people";
const AS_MANAGER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "manager" } } };
const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };

function renderGroups(routes: Parameters<typeof renderApp>[0], me = SIGNED_IN) {
  return renderApp({ "/api/me": me, "/api/rooms": NO_ROOMS, "/api/members": PEOPLE, ...routes }, PATH);
}

async function openGroupsTab() {
  const tab = await screen.findByRole("tab", { name: "Groups" });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
}

const groupNames = async () =>
  within(await screen.findByRole("list", { name: "Groups" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

// fails if: the Groups tab is missing, asks for the groups before it opens, or a group does not say who is in it
it.each([
  { role: "an Owner", me: SIGNED_IN },
  { role: "a Manager", me: AS_MANAGER },
])("$role finds the groups of the workspace in People's Groups tab, with who is in each", async ({ me }) => {
  const { api } = renderGroups({ "/api/groups": GROUPS }, me);
  await screen.findByRole("list", { name: "People" });
  expect(api.requests).not.toContain("GET /api/groups");

  await openGroupsTab();

  expect(await groupNames()).toEqual(["Sales", "Design"]);
  expect(screen.getByRole("listitem", { name: "Sales" })).toHaveTextContent("2 people · Bruno Lima and Diego Rocha");
  expect(screen.getByRole("listitem", { name: "Design" })).toHaveTextContent("No people yet");
  expect(screen.getByRole("button", { name: "New group" })).toBeEnabled();
});

// fails if: a member reaches People or the groups, which only Owners and Managers manage
it("a member at People gets Work and the groups are never asked for", async () => {
  const { api } = renderApp({ "/api/me": AS_MEMBER, "/api/rooms": NO_ROOMS }, PATH);

  expect(await screen.findByRole("button", { name: "Work" })).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("tab", { name: "Groups" })).toBeNull();
  expect(api.requests).not.toContain("GET /api/groups");
});
