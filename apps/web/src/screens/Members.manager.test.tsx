import { ChangeRoleBody } from "@agora/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "@/testing/render-app.tsx";
import { openSidebarArea } from "@/testing/sidebar-area.ts";

// #952 (ADR-0107): the Manager in People, and the Owner naming one.

const BRUNO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const MIA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d4";
const DIEGO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";
const FABIO_INVITE = "invite_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";

type Role = "owner" | "manager" | "member";
const person = (userId: string, name: string, role: Role) => ({
  userId,
  name,
  email: `${name.split(" ")[0]?.toLowerCase()}@acme.com`,
  role,
  canCreateAgents: role === "owner",
});
const bruno = person(BRUNO, "Bruno Lima", "owner");
const mia = person(MIA, "Mia Costa", "manager");
const diego = person(DIEGO, "Diego Rocha", "member");
const fabio = {
  id: FABIO_INVITE,
  email: "fabio@acme.com",
  status: "pending",
  expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
  inviterName: "Bruno Lima",
};

const MEMBERS = "/api/members";
const PATH = "/manage/people";
const AS_MANAGER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "manager" } } };
const you = person(USER.id, USER.name, "manager");
const ACME_FOR_MANAGER = { status: 200, body: { members: [bruno, { ...you }, diego], invites: [fabio] } };
const ACME_FOR_OWNER = {
  status: 200,
  body: { members: [person(USER.id, USER.name, "owner"), bruno, mia, diego], invites: [] },
};

const peopleList = () => screen.findByRole("list", { name: "People" });
const rowOf = async (name: string) => within(await peopleList()).getByRole("listitem", { name });

async function openActions(row: HTMLElement, name: string) {
  fireEvent.keyDown(within(row).getByRole("button", { name: `Actions for ${name}` }), { key: "Enter" });
  return (await screen.findAllByRole("menuitem")).map((item) => item.textContent ?? "");
}
const choose = (item: string) => fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(`^${item}`) }));

// fails if: a Manager does not reach Manage, or Manage offers them All Rooms or Runs, which only an Owner reads
it("a Manager opens Manage from Work and finds People alone in it", async () => {
  renderApp({ "/api/me": AS_MANAGER, "/api/rooms": NO_ROOMS, [MEMBERS]: ACME_FOR_MANAGER });

  await screen.findByRole("list", { name: "Rooms" });
  await openSidebarArea("Manage");

  expect(await rowOf("Diego Rocha")).toBeVisible();
  expect(window.location.pathname).toBe(PATH);
  expect(within(sidebar()).getByRole("link", { name: "People" })).toHaveAttribute("aria-current", "page");
  expect(within(sidebar()).queryByRole("link", { name: "All Rooms" })).toBeNull();
  expect(within(sidebar()).queryByRole("link", { name: "Runs" })).toBeNull();
  expect(within(sidebar()).queryByRole("link", { name: "Governance" })).toBeNull();
  expect(screen.getByRole("button", { name: "Invite people" })).toBeEnabled();
});

// fails if: a Manager at the address of All Rooms or Runs reaches it, or the Rooms or runs are asked for
it.each(["/manage/rooms", "/manage/governance", "/manage/runs"])("a Manager at %s is taken to People", async (path) => {
  const { api } = renderApp({ "/api/me": AS_MANAGER, "/api/rooms": NO_ROOMS, [MEMBERS]: ACME_FOR_MANAGER }, path);

  expect(await rowOf("Diego Rocha")).toBeVisible();
  await waitFor(() => expect(window.location.pathname).toBe(PATH));
  expect(api.requests).not.toContain("GET /api/rooms/all");
  expect(api.requests.some((request) => request.startsWith("GET /api/runs"))).toBe(false);
  expect(api.requests).not.toContain("GET /api/governance");
});

// fails if: a Manager is offered a change of role, the agents permission, or any action on an Owner or a Manager
it("a Manager's menus offer only removing a member and the invites' actions", async () => {
  renderApp({ "/api/me": AS_MANAGER, "/api/rooms": NO_ROOMS, [MEMBERS]: ACME_FOR_MANAGER }, PATH);

  expect(await openActions(await rowOf("Diego Rocha"), "Diego Rocha")).toEqual(["Remove from workspace"]);
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  expect(within(await rowOf("Bruno Lima")).queryByRole("button", { name: "Actions for Bruno Lima" })).toBeNull();
  const self = `${USER.name} (you)`;
  expect(within(await rowOf(self)).queryByRole("button", { name: `Actions for ${self}` })).toBeNull();
  expect(await rowOf(self)).toHaveTextContent("Manager");
  const invites = await screen.findByRole("list", { name: "Pending invites" });
  const invite = within(invites).getByRole("listitem", { name: "fabio@acme.com" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(await openActions(invite, "fabio@acme.com")).toEqual(["Resend invite", "Revoke invite"]);
});

// fails if: an Owner's menus do not offer naming a Manager, changing an Owner to Manager, or a Manager's way back
it.each([
  { name: "Diego Rocha", actions: ["Make owner", "Make manager", "Allow creating agents", "Remove from workspace"] },
  { name: "Mia Costa", actions: ["Make owner", "Change to member", "Allow creating agents", "Remove from workspace"] },
  { name: "Bruno Lima", actions: ["Change to manager", "Change to member", "Remove from workspace"] },
])("an Owner's menu on $name offers the roles that fit", async ({ name, actions }) => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [MEMBERS]: ACME_FOR_OWNER }, PATH);

  expect(await openActions(await rowOf(name), name)).toEqual(actions);
});

// fails if: Make manager does not ask first, sends another role, or the row keeps Member
it("Make manager asks to confirm, sends the Manager role and the row shows Manager", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME_FOR_OWNER,
      [`PUT ${MEMBERS}/${DIEGO}/role`]: { status: 200, body: { ...diego, role: "manager" } },
    },
    PATH,
  );
  await openActions(await rowOf("Diego Rocha"), "Diego Rocha");
  choose("Make manager");

  const dialog = await screen.findByRole("dialog", { name: "Make Diego Rocha a Manager?" });
  expect(dialog).toHaveTextContent(
    "Managers invite and remove members. They don't see the Rooms of Acme or change anyone's role.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Make manager" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await rowOf("Diego Rocha")).toHaveTextContent("DRDiego Rochadiego@acme.comManager");
  expect(ChangeRoleBody.parse(api.bodies.at(-1))).toEqual({ role: "manager" });
});

// fails if: Change to manager does not warn that the Owner stops seeing every Room, or sends another role
it("Change to manager asks to confirm, sends the Manager role and the row shows Manager", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME_FOR_OWNER,
      [`PUT ${MEMBERS}/${BRUNO}/role`]: { status: 200, body: { ...bruno, role: "manager" } },
    },
    PATH,
  );
  await openActions(await rowOf("Bruno Lima"), "Bruno Lima");
  choose("Change to manager");

  const dialog = await screen.findByRole("alertdialog", { name: "Change Bruno Lima to Manager?" });
  expect(dialog).toHaveTextContent("Bruno will no longer change roles, or see every Room in Acme.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Change to manager" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(await rowOf("Bruno Lima")).toHaveTextContent("Manager");
  expect(ChangeRoleBody.parse(api.bodies.at(-1))).toEqual({ role: "manager" });
});

// fails if: a Manager made member tells only "invite or remove people" apart from what an Owner made member loses
it("Change to member on a Manager says they stop inviting and removing people", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [MEMBERS]: ACME_FOR_OWNER }, PATH);
  await openActions(await rowOf("Mia Costa"), "Mia Costa");
  choose("Change to member");

  const dialog = await screen.findByRole("alertdialog", { name: "Change Mia Costa to Member?" });
  expect(dialog).toHaveTextContent("Mia will no longer invite or remove people in Acme.");
});

// fails if: an Owner who makes themself a Manager keeps the Owner's Manage until the page is loaded again
it("an Owner who changes themself to Manager has the session read again, and Manage keeps People alone", async () => {
  const self = person(USER.id, USER.name, "owner");
  const { api } = renderApp(
    {
      "/api/me": [SIGNED_IN, AS_MANAGER],
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME_FOR_OWNER,
      [`PUT ${MEMBERS}/${USER.id}/role`]: { status: 200, body: { ...self, role: "manager" } },
    },
    PATH,
  );
  const name = `${USER.name} (you)`;
  await openActions(await rowOf(name), name);
  choose("Change to manager");
  const dialog = await screen.findByRole("alertdialog", { name: `Change ${USER.name} to Manager?` });
  fireEvent.click(within(dialog).getByRole("button", { name: "Change to manager" }));

  await waitFor(() => expect(api.requests.filter((request) => request === "GET /api/me")).toHaveLength(2));
  await openSidebarArea("Manage");
  expect(await peopleList()).toBeVisible();
  expect(within(sidebar()).queryByRole("link", { name: "All Rooms" })).toBeNull();
});
