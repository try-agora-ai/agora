import { CollectionGrantBody, type CollectionResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { wasRead, writes } from "@/testing/requests.ts";
import { CollectionGroups } from "./collection-groups.tsx";
import { CollectionPage } from "./collection-page.tsx";

// #961 (ADR-0105): a group's access on a Collection's Access tab, for its Owners and maintainers.

afterEach(() => vi.useRealTimers());

const ANA = {
  userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a4b2",
  name: "Ana Lima",
  email: "ana@acme.com",
  role: "owner" as const,
  canCreateAgents: true,
  allowedToCreateAgents: true,
};
const SALES = "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a4f1";
const DESIGN = "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a4f2";
const DOCS: CollectionResponse = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1",
  name: "Product docs",
  items: [],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: true,
};
const GROUPS_URL = `/api/collections/${DOCS.id}/groups`;
const NO_CONTENT = { status: 204, body: null };
const sales = { id: SALES, name: "Sales", memberCount: 3 };
const design = { id: DESIGN, name: "Design", memberCount: 1 };
const grantOf = (group: typeof sales, role: "reader" | "maintainer", by: string | null = ANA.name) => ({
  group,
  role,
  grantedBy: { id: ANA.userId, name: by },
  grantedAt: "2026-11-02T10:00:00.000Z",
});
const answer = (grants: ReturnType<typeof grantOf>[], groups: (typeof sales)[]) => ({
  status: 200,
  body: { grants, groups },
});
const problem = (status: number, code: string, title: string) => ({
  status,
  body: { type: "about:blank", title, status, code },
});

function renderPage(routes: Parameters<typeof fakeApiFetch>[0], collection = DOCS) {
  const api = fakeApiFetch({
    [`/api/collections/${collection.id}`]: { status: 200, body: collection },
    "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    "/api/members": { status: 200, body: { members: [ANA], invites: [] } },
    [`/api/collections/${collection.id}/grants`]: { status: 200, body: { grants: [] } },
    [`/api/collections/${collection.id}/agents`]: { status: 200, body: { agents: [], otherAgents: 0 } },
    [`/api/collections/${collection.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    ...routes,
  });
  const went: string[] = [];
  render(
    <CollectionPage
      client={createApiClient({ fetch: api.fetch })}
      collectionId={collection.id}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => went.push("signed out")}
      onBack={() => went.push("back")}
      onEdit={() => went.push("edit")}
      onRemoved={() => went.push("removed")}
      onOpenRoom={(roomId) => went.push(`room ${roomId}`)}
    />,
  );
  return { api, went };
}

const groupRows = async () =>
  within(await screen.findByRole("list", { name: "Groups with access" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

// fails if: a group's grant does not say how many are in it, who gave it and when, or which role it has
it("the Access tab lists the groups with access, their size, who gave it and the role", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 7, 12) });
  renderPage({
    [GROUPS_URL]: answer([grantOf(sales, "maintainer"), grantOf(design, "reader", null)], []),
  });

  expect(await groupRows()).toEqual(["Sales", "Design"]);
  const row = screen.getByRole("listitem", { name: "Sales" });
  expect(row).toHaveTextContent("3 people");
  expect(row).toHaveTextContent("Given by Ana Lima on Nov 2");
  expect(screen.getByRole("listitem", { name: "Design" })).toHaveTextContent("1 personGiven by a former member");
  expect(screen.getByRole("combobox", { name: "Role for Sales" })).toHaveValue("maintainer");
  expect(screen.getByRole("combobox", { name: "Role for Sales" })).toBeEnabled();
  expect(within(row).getByRole("button", { name: "Remove" })).toBeEnabled();
  expect(screen.getByRole("combobox", { name: "Role for Design" })).toHaveValue("reader");
});

// fails if: a member, who does not manage the Collection, has the groups asked for or sees them
it("a member of the Collection is not shown its groups, nor are they asked for", async () => {
  const { api } = renderPage({}, { ...DOCS, canManage: false });

  await screen.findByRole("list", { name: "Content" });
  expect(screen.queryByRole("heading", { name: "Groups" })).toBeNull();
  expect(wasRead(api.requests, GROUPS_URL)).toBe(false);
});

// fails if: Give a group access sends another group or role, or the group does not show with access afterwards
it.each([
  { role: "reader" as const, label: "Reader" },
  { role: "maintainer" as const, label: "Maintainer" },
])("Give a group access gives the chosen group the $role role", async ({ role, label }) => {
  const { api } = renderPage({
    [GROUPS_URL]: [answer([], [sales, design]), answer([grantOf(design, role)], [sales])],
    [`PATCH ${GROUPS_URL}/${DESIGN}`]: NO_CONTENT,
  });
  expect(await screen.findByText("No group has access yet.")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Give a group access" }));
  const dialog = await screen.findByRole("dialog", { name: "Give a group access to Product docs" });
  const group = within(dialog).getByRole("combobox", { name: "Group" });
  expect(
    within(group)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Sales · 3 people", "Design · 1 person"]);
  fireEvent.change(group, { target: { value: DESIGN } });
  fireEvent.change(within(dialog).getByRole("combobox", { name: "Access role" }), { target: { value: role } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await groupRows()).toEqual(["Design"]);
  expect(screen.getByRole("combobox", { name: "Role for Design" })).toHaveDisplayValue(label);
  expect(writes(api.requests)).toEqual([`PATCH ${GROUPS_URL}/${DESIGN}`]);
  expect(CollectionGrantBody.parse(api.bodies.at(-1))).toEqual({ role });
});

// fails if: the first group is not the one given access when none is chosen, or a refusal closes the dialog
it("Give a group access gives the first group as a reader, and a refusal keeps the dialog with the reason", async () => {
  const { api } = renderPage({
    [GROUPS_URL]: answer([], [sales]),
    [`PATCH ${GROUPS_URL}/${SALES}`]: [
      problem(403, "forbidden", "Only maintainers can give access"),
      new Promise(() => undefined),
    ],
  });
  await screen.findByText("No group has access yet.");

  fireEvent.click(screen.getByRole("button", { name: "Give a group access" }));
  const dialog = await screen.findByRole("dialog", { name: "Give a group access to Product docs" });
  expect(dialog).toHaveTextContent("Whoever is in the group can use Product docs and give it to the agents they edit.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Only maintainers can give access");
  expect(CollectionGrantBody.parse(api.bodies.at(-1))).toEqual({ role: "reader" });
  // A new attempt replaces the last error: only the one on its way shows.
  fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));
  expect(await within(dialog).findByRole("status")).toHaveTextContent("Giving access…");
  expect(within(dialog).queryByRole("alert")).toBeNull();
});

// fails if: a workspace without groups offers to give one access, or does not say where groups are made
it("a workspace without groups says where to create them, and offers none", async () => {
  renderPage({ [GROUPS_URL]: answer([], []) });

  expect(
    await screen.findByText("No groups yet. Owners and Managers create them in Manage → People → Groups."),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Give a group access" })).toBeDisabled();
});

// fails if: changing a group's role sends another role or group, or the new role does not show
it("changing a group's role sends it and shows the new role", async () => {
  const { api } = renderPage({
    [GROUPS_URL]: [answer([grantOf(sales, "reader")], []), answer([grantOf(sales, "maintainer")], [])],
    [`PATCH ${GROUPS_URL}/${SALES}`]: NO_CONTENT,
  });
  await groupRows();

  fireEvent.change(screen.getByRole("combobox", { name: "Role for Sales" }), { target: { value: "maintainer" } });

  await waitFor(() => expect(screen.getByRole("combobox", { name: "Role for Sales" })).toHaveValue("maintainer"));
  expect(CollectionGrantBody.parse(api.bodies.at(-1))).toEqual({ role: "maintainer" });
});

// fails if: a refused change of role is not said
it("a refused change of role says why", async () => {
  renderPage({
    [GROUPS_URL]: answer([grantOf(sales, "reader")], []),
    [`PATCH ${GROUPS_URL}/${SALES}`]: problem(404, "group_not_found", "The group was not found"),
  });
  await groupRows();

  fireEvent.change(screen.getByRole("combobox", { name: "Role for Sales" }), { target: { value: "maintainer" } });

  expect(await screen.findByText("The group was not found")).toBeVisible();
});

// fails if: Remove takes a group's access without asking, removes another group's, or the group stays listed
it("Remove asks first, then takes the group's access away", async () => {
  const { api } = renderPage({
    [GROUPS_URL]: [answer([grantOf(sales, "reader")], [design]), answer([], [sales, design])],
    [`DELETE ${GROUPS_URL}/${SALES}`]: NO_CONTENT,
  });
  await groupRows();

  fireEvent.click(within(screen.getByRole("listitem", { name: "Sales" })).getByRole("button", { name: "Remove" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Remove Sales's access?" });
  expect(dialog).toHaveTextContent(
    "Whoever is in Sales can't use Product docs through the group anymore. Access given to a person directly stays.",
  );
  expect(writes(api.requests)).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove access" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(await screen.findByText("No group has access yet.")).toBeVisible();
  expect(writes(api.requests)).toEqual([`DELETE ${GROUPS_URL}/${SALES}`]);
});

// fails if: a failed removal closes the dialog or hides the reason
it("a removal that could not reach the API keeps the dialog with the reason", async () => {
  renderPage({
    [GROUPS_URL]: answer([grantOf(sales, "reader")], []),
    [`DELETE ${GROUPS_URL}/${SALES}`]: new Error("offline"),
  });
  await groupRows();

  fireEvent.click(within(screen.getByRole("listitem", { name: "Sales" })).getByRole("button", { name: "Remove" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Remove Sales's access?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove access" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
});

// fails if: a failed reading of the groups cannot be tried again, or leaves Give a group access on
it("a failed reading of the groups says so, and Try again reads them", async () => {
  renderPage({ [GROUPS_URL]: [problem(503, "service_unavailable", "Down"), answer([grantOf(sales, "reader")], [])] });

  await screen.findByText("Could not reach Agora.");
  expect(screen.getByRole("button", { name: "Give a group access" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  expect(await groupRows()).toEqual(["Sales"]);
});

// fails if: a session that ended while reading the groups does not sign the person out
it("a session that ended while reading the groups signs the person out", async () => {
  const { went } = renderPage({ [GROUPS_URL]: problem(401, "unauthorized", "Sign in to continue") });

  await waitFor(() => expect(went).toContain("signed out"));
});

// fails if: the groups of the Collection opened before are kept, or a reading left behind is not cancelled
it("the groups are read again for another Collection, and the reading left behind is cancelled", async () => {
  const other = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c2";
  const api = fakeApiFetch({
    [GROUPS_URL]: new Promise(() => undefined),
    [`/api/collections/${other}/groups`]: answer([grantOf(sales, "reader")], []),
  });
  const props = { client: createApiClient({ fetch: api.fetch }), collectionName: "Docs", messageOf: () => "Failed." };
  const { rerender } = render(<CollectionGroups {...props} collectionId={DOCS.id} />);
  expect(await screen.findByRole("status", { name: "Loading groups" })).toBeVisible();

  rerender(<CollectionGroups {...props} collectionId={other} />);

  expect(await groupRows()).toEqual(["Sales"]);
  expect(api.signals[0]?.aborted).toBe(true);
});
