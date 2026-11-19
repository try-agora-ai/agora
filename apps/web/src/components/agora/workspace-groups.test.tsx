import { GroupNameBody } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { writes } from "@/testing/requests.ts";
import { USER } from "@/testing/web-fixtures.ts";
import { WorkspaceGroups } from "./workspace-groups.tsx";

// #961 (ADR-0105): the groups of the workspace, as Manage → People → Groups shows them to Owners and Managers.

const BRUNO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const DIEGO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";
const SALES = "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const DESIGN = "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2";
const DOCS = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e7";
const PLAYBOOK = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e8";

type Role = "owner" | "manager" | "member";
const person = (userId: string, name: string, role: Role) => ({
  userId,
  name,
  email: `${name.split(" ")[0]?.toLowerCase()}@acme.com`,
  photoVersion: null,
  role,
  canCreateAgents: false,
  allowedToCreateAgents: false,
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

const NO_CONTENT = { status: 204, body: null };
const problem = (status: number, code: string, title: string, detail?: string) => ({
  status,
  body: { type: "about:blank", title, status, code, ...(detail && { detail }) },
});

function renderGroups(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
  const went: string[] = [];
  render(
    <WorkspaceGroups
      client={createApiClient({ fetch: api.fetch })}
      people={PEOPLE.body.members}
      failureText={(failure) => (failure === "unreachable" ? "Could not reach Agora." : "Agora is unavailable.")}
      onSignedOut={() => went.push("signed out")}
      onChanged={() => went.push("changed")}
    />,
  );
  return { api, went };
}

const groupNames = async () =>
  within(await screen.findByRole("list", { name: "Groups" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

async function choose(groupName: string, action: string) {
  const row = within(await screen.findByRole("list", { name: "Groups" })).getByRole("listitem", { name: groupName });
  const actions = within(row).getByRole("button", { name: `Actions for ${groupName}` });
  expect(actions).toBeEnabled();
  fireEvent.keyDown(actions, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: action }));
}

// fails if: a workspace without groups shows an empty list instead of saying what groups are for
it("a workspace without groups says how a group is used", async () => {
  renderGroups({ "/api/groups": { status: 200, body: { groups: [] } } });

  expect(
    await screen.findByText("No groups yet. Create one to give several people access to a Collection at once."),
  ).toBeVisible();
  expect(screen.queryByRole("list", { name: "Groups" })).toBeNull();
});

// fails if: a failed reading of the groups is not said, or Try again does not read them again
it("a failed reading of the groups says so, and Try again reads them", async () => {
  renderGroups({ "/api/groups": [problem(503, "service_unavailable", "Down"), GROUPS] });

  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

  expect(await groupNames()).toEqual(["Sales", "Design"]);
});

// fails if: a session that ended while reading the groups leaves the page showing an error
it("a session that ended while reading the groups signs the person out", async () => {
  const { went } = renderGroups({ "/api/groups": problem(401, "unauthorized", "Sign in to continue") });

  await waitFor(() => expect(went).toEqual(["signed out"]));
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: New group sends another name, or the new group does not show once created
it("New group creates the group with the name typed and lists it", async () => {
  const marketing = group("group_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f3", "Marketing", []);
  const { api } = renderGroups({
    "/api/groups": [GROUPS, { status: 200, body: { groups: [design, marketing, sales] } }],
    "POST /api/groups": { status: 201, body: marketing },
  });
  await groupNames();

  fireEvent.click(screen.getByRole("button", { name: "New group" }));
  const dialog = await screen.findByRole("dialog", { name: "New group" });
  expect(within(dialog).getByPlaceholderText("e.g. Sales")).toBe(within(dialog).getByLabelText("Name"));
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: " Marketing " } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create group" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await groupNames()).toEqual(["Design", "Marketing", "Sales"]);
  expect(GroupNameBody.parse(api.bodies.at(-1))).toEqual({ name: "Marketing" });
});

// fails if: an empty name is sent, or the field does not say what the contract asks for
it("New group with no name says to enter one and sends nothing", async () => {
  const { api } = renderGroups({ "/api/groups": GROUPS });
  await groupNames();

  fireEvent.click(screen.getByRole("button", { name: "New group" }));
  const dialog = await screen.findByRole("dialog", { name: "New group" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "   " } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create group" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Enter a name for the group.");
  expect(writes(api.requests)).toEqual([]);
});

// fails if: a name another group has closes the dialog, or the API's reason is not shown
it("a name another group has keeps the dialog open with the API's reason", async () => {
  renderGroups({
    "/api/groups": GROUPS,
    "POST /api/groups": problem(
      409,
      "group_name_taken",
      "The name is taken",
      "name: Another group in this workspace has this name.",
    ),
  });
  await groupNames();

  fireEvent.click(screen.getByRole("button", { name: "New group" }));
  const dialog = await screen.findByRole("dialog", { name: "New group" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "sales" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create group" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Another group in this workspace has this name.");
});

// fails if: a creation that could not reach the API closes the dialog or says nothing
it("a creation that could not reach the API keeps the dialog open and says so", async () => {
  renderGroups({ "/api/groups": GROUPS, "POST /api/groups": new Error("offline") });
  await groupNames();

  fireEvent.click(screen.getByRole("button", { name: "New group" }));
  const dialog = await screen.findByRole("dialog", { name: "New group" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Marketing" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create group" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  expect(screen.getByRole("dialog", { name: "New group" })).toBeVisible();
});

// fails if: Rename opens without the current name, renames another group, or the list keeps the old name
it("Rename opens with the group's name and renames it", async () => {
  const { api } = renderGroups({
    "/api/groups": [GROUPS, { status: 200, body: { groups: [design, { ...sales, name: "Revenue" }] } }],
    [`PATCH /api/groups/${SALES}`]: NO_CONTENT,
  });

  await choose("Sales", "Rename");
  const dialog = await screen.findByRole("dialog", { name: "Rename Sales" });
  const field = within(dialog).getByLabelText("Name");
  expect(field).toHaveValue("Sales");
  fireEvent.change(field, { target: { value: "Revenue" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await groupNames()).toEqual(["Design", "Revenue"]);
  expect(GroupNameBody.parse(api.bodies.at(-1))).toEqual({ name: "Revenue" });
});

// fails if: Manage people does not start from who is in the group, or sends anything but the people added and taken out
it("Manage people adds the people checked and takes out the ones unchecked", async () => {
  const onlyAda = group(SALES, "Sales", [{ id: USER.id, name: USER.name }]);
  const { api } = renderGroups({
    "/api/groups": [GROUPS, { status: 200, body: { groups: [onlyAda, design] } }],
    [`PUT /api/groups/${SALES}/members/${USER.id}`]: NO_CONTENT,
    [`DELETE /api/groups/${SALES}/members/${BRUNO}`]: NO_CONTENT,
    [`DELETE /api/groups/${SALES}/members/${DIEGO}`]: NO_CONTENT,
  });

  await choose("Sales", "Manage people");
  const dialog = await screen.findByRole("dialog", { name: "People in Sales" });
  const save = within(dialog).getByRole("button", { name: "Save" });
  expect(dialog).toHaveTextContent(
    "Whoever is in Sales reads the Collections it has access to, and stops when taken out.",
  );
  expect(within(dialog).getByRole("checkbox", { name: /Bruno Lima/ })).toBeChecked();
  expect(within(dialog).getByRole("checkbox", { name: /Diego Rocha/ })).toBeChecked();
  expect(within(dialog).getByRole("checkbox", { name: /Ada Lovelace/ })).not.toBeChecked();
  expect(save).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Ada Lovelace/ }));
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Diego Rocha/ }));
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Bruno Lima/ }));
  fireEvent.click(save);

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await screen.findByRole("listitem", { name: "Sales" })).toHaveTextContent("1 person · Ada Lovelace");
  expect(writes(api.requests)).toEqual([
    `PUT /api/groups/${SALES}/members/${USER.id}`,
    `DELETE /api/groups/${SALES}/members/${BRUNO}`,
    `DELETE /api/groups/${SALES}/members/${DIEGO}`,
  ]);
});

// fails if: a refused change of who is in the group closes the dialog or sends the rest anyway
it.each([
  { change: "adding", method: "PUT", userId: USER.id, label: /Ada Lovelace/ },
  { change: "taking out", method: "DELETE", userId: BRUNO, label: /Bruno Lima/ },
])("a refused $change keeps the dialog open with the reason", async ({ method, userId, label }) => {
  const { api } = renderGroups({
    "/api/groups": GROUPS,
    [`${method} /api/groups/${SALES}/members/${userId}`]: problem(404, "not_found", "Not found"),
  });

  await choose("Sales", "Manage people");
  const dialog = await screen.findByRole("dialog", { name: "People in Sales" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: label }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Not found");
  expect(within(dialog).getByRole("button", { name: "Save" })).toBeEnabled();
  expect(writes(api.requests)).toEqual([`${method} /api/groups/${SALES}/members/${userId}`]);
});

const IMPACT = {
  status: 200,
  body: {
    people: [
      {
        person: { id: DIEGO, name: "Diego Rocha" },
        collections: [
          { id: DOCS, name: "Product docs" },
          { id: PLAYBOOK, name: "Sales playbook" },
        ],
        roomCount: 2,
      },
      { person: { id: BRUNO, name: "Bruno Lima" }, collections: [{ id: DOCS, name: "Product docs" }], roomCount: 0 },
    ],
    roomCount: 3,
  },
};

// fails if: the removal does not show who loses which Collections and where they are suspended, or removes another group
it("Remove group shows who would lose access and where, then removes the group", async () => {
  const { api } = renderGroups({
    "/api/groups": [GROUPS, { status: 200, body: { groups: [design] } }],
    [`/api/groups/${SALES}/removal-impact`]: IMPACT,
    [`DELETE /api/groups/${SALES}`]: NO_CONTENT,
  });

  await choose("Sales", "Remove group");
  const dialog = await screen.findByRole("alertdialog", { name: "Remove Sales?" });
  const loses = await within(dialog).findByRole("list", { name: "Who loses access" });
  expect(dialog).toHaveTextContent("2 people would lose access, and be suspended in 3 Rooms.");
  expect(within(loses).getByRole("listitem", { name: "Diego Rocha" })).toHaveTextContent(
    "Diego RochaLoses Product docs and Sales playbook · Suspended in 2 Rooms",
  );
  expect(within(loses).getByRole("listitem", { name: "Bruno Lima" })).toHaveTextContent("Bruno LimaLoses Product docs");
  expect(within(loses).getByRole("listitem", { name: "Bruno Lima" })).not.toHaveTextContent("Suspended");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove group" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(await groupNames()).toEqual(["Design"]);
  expect(writes(api.requests)).toEqual([`DELETE /api/groups/${SALES}`]);
});

// fails if: the counts of a single person and Room read as plural, or a removal no one feels names a list
it.each([
  {
    impact: {
      people: [
        { person: { id: DIEGO, name: "Diego Rocha" }, collections: [{ id: DOCS, name: "Product docs" }], roomCount: 1 },
      ],
      roomCount: 1,
    },
    text: "1 person would lose access, and be suspended in 1 Room.",
    line: "Loses Product docs · Suspended in 1 Room",
  },
  {
    impact: {
      people: [
        { person: { id: DIEGO, name: "Diego Rocha" }, collections: [{ id: DOCS, name: "Product docs" }], roomCount: 0 },
      ],
      roomCount: 0,
    },
    text: "1 person would lose access.",
    line: "Loses Product docs",
  },
])("the removal says $text", async ({ impact, text, line }) => {
  renderGroups({ "/api/groups": GROUPS, [`/api/groups/${SALES}/removal-impact`]: { status: 200, body: impact } });

  await choose("Sales", "Remove group");
  const dialog = await screen.findByRole("alertdialog", { name: "Remove Sales?" });
  expect(await within(dialog).findByRole("listitem", { name: "Diego Rocha" })).toHaveTextContent(`Diego Rocha${line}`);
  expect(dialog).toHaveTextContent(text);
});

// fails if: a group whose removal no one feels shows a list, or the removal can be confirmed before the impact is read
it("a removal no one would feel says so, and waits for the impact before it can be confirmed", async () => {
  let answer: (reply: { status: number; body: unknown }) => void = () => undefined;
  renderGroups({
    "/api/groups": GROUPS,
    [`/api/groups/${DESIGN}/removal-impact`]: new Promise((resolve) => {
      answer = resolve;
    }),
  });

  await choose("Design", "Remove group");
  const dialog = await screen.findByRole("alertdialog", { name: "Remove Design?" });
  expect(within(dialog).getByRole("status", { name: "Loading who loses access" })).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Remove group" })).toBeDisabled();
  answer({ status: 200, body: { people: [], roomCount: 0 } });

  expect(await within(dialog).findByText("No one would lose access to a Collection.")).toBeVisible();
  expect(within(dialog).queryByRole("list", { name: "Who loses access" })).toBeNull();
  expect(within(dialog).getByRole("button", { name: "Remove group" })).toBeEnabled();
});

// fails if: a failed reading of the impact cannot be tried again, or a refused removal closes the dialog
it("a failed impact is read again on Try again, and a refused removal keeps the dialog with the reason", async () => {
  renderGroups({
    "/api/groups": GROUPS,
    [`/api/groups/${SALES}/removal-impact`]: [problem(503, "service_unavailable", "Down"), IMPACT],
    [`DELETE /api/groups/${SALES}`]: problem(404, "group_not_found", "The group was not found"),
  });

  await choose("Sales", "Remove group");
  const dialog = await screen.findByRole("alertdialog", { name: "Remove Sales?" });
  fireEvent.click(await within(dialog).findByRole("button", { name: "Try again" }));
  await within(dialog).findByRole("list", { name: "Who loses access" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove group" }));

  expect(await within(dialog).findByText("The group was not found")).toBeVisible();
  expect(screen.getByRole("alertdialog", { name: "Remove Sales?" })).toBeVisible();
});

// fails if: the removal on its way is not shown alone and cannot be sent twice, or a new attempt keeps the last error
it("a removal on its way says so and waits, and trying again replaces the last error", async () => {
  const first = Promise.withResolvers<{ status: number; body: unknown }>();
  const second = Promise.withResolvers<{ status: number; body: unknown }>();
  renderGroups({
    "/api/groups": [GROUPS, { status: 200, body: { groups: [design] } }],
    [`/api/groups/${SALES}/removal-impact`]: IMPACT,
    [`DELETE /api/groups/${SALES}`]: [first.promise, second.promise],
  });

  await choose("Sales", "Remove group");
  const dialog = await screen.findByRole("alertdialog", { name: "Remove Sales?" });
  await within(dialog).findByRole("list", { name: "Who loses access" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove group" }));
  expect(await within(dialog).findByRole("status")).toHaveTextContent("Removing Sales…");
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  first.resolve(problem(409, "group_name_taken", "Try once more"));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Try once more");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove group" }));
  expect(await within(dialog).findByRole("status")).toHaveTextContent("Removing Sales…");
  expect(within(dialog).queryByRole("alert")).toBeNull();
  second.resolve(NO_CONTENT);

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(await groupNames()).toEqual(["Design"]);
});

// fails if: the readings of the groups and of a removal's impact are not cancelled when what asked for them goes
it("leaving cancels the reading of the groups, and closing the removal cancels the reading of its impact", async () => {
  const { api } = renderGroups({
    "/api/groups": GROUPS,
    [`/api/groups/${SALES}/removal-impact`]: new Promise(() => undefined),
  });
  await choose("Sales", "Remove group");
  const dialog = await screen.findByRole("alertdialog", { name: "Remove Sales?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(api.signals.map((signal) => signal.aborted)).toEqual([false, true]);
});

// fails if: the groups' reading is not cancelled when the page goes
it("a page that goes cancels the reading of the groups", async () => {
  const api = fakeApiFetch({ "/api/groups": new Promise(() => undefined) });
  const { unmount } = render(
    <WorkspaceGroups
      client={createApiClient({ fetch: api.fetch })}
      people={[]}
      failureText={() => "Failed."}
      onSignedOut={() => undefined}
      onChanged={() => undefined}
    />,
  );
  expect(await screen.findByRole("status", { name: "Loading groups" })).toBeVisible();

  unmount();

  expect(api.signals[0]?.aborted).toBe(true);
});
