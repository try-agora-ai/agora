import type { CollectionResponse } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { wasRead, writes } from "@/testing/requests.ts";
import { CollectionPage } from "./collection-page.tsx";

afterEach(() => vi.useRealTimers());

const NOTION = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a1";
const FILES = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a3";
const DATA_SOURCES = {
  status: 200,
  body: {
    dataSources: [
      { id: NOTION, name: "Notion", kind: "notion" },
      { id: FILES, name: "Files", kind: "upload" },
    ],
  },
};

const person = (id: string, name: string, role: "owner" | "member") => ({
  userId: `user_0199e5c2-7f3a-7b4c-8d5e-6f708192a4${id}`,
  name,
  email: `${name.split(" ")[0]?.toLowerCase()}@acme.com`,
  role,
  canCreateAgents: role === "owner",
  allowedToCreateAgents: role === "owner",
});
const ANA = person("b2", "Ana Lima", "owner");
const BRUNO = person("b1", "Bruno Costa", "member");
const GABRIELA = person("b3", "Gabriela Melo", "member");
const MEMBERS = { status: 200, body: { members: [ANA, BRUNO, GABRIELA], invites: [] } };
// #961: the Access tab also reads the groups with access; these tests are about people.
const NO_GROUPS = { status: 200, body: { grants: [], groups: [] } };

const DOCS: CollectionResponse = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1",
  name: "Product docs",
  items: [
    { dataSourceId: NOTION, nodeId: "roadmap", title: "Roadmap", nodeKind: "notion_page" },
    { dataSourceId: FILES, nodeId: null, title: "Files", nodeKind: null },
  ],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: true,
};
const grantOf = (who: typeof BRUNO) => ({
  person: { id: who.userId, name: who.name },
  grantedBy: { id: ANA.userId, name: ANA.name },
  grantedAt: "2026-10-05T10:00:00.000Z",
});
const GRANTS_URL = `/api/collections/${DOCS.id}/grants`;

function renderPage(routes: Parameters<typeof fakeApiFetch>[0], collection = DOCS) {
  const api = fakeApiFetch({
    [`/api/collections/${collection.id}`]: { status: 200, body: collection },
    "/api/library/data-sources": DATA_SOURCES,
    "/api/members": MEMBERS,
    [`/api/collections/${collection.id}/agents`]: { status: 200, body: { agents: [], otherAgents: 0 } },
    [`/api/collections/${collection.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`/api/collections/${collection.id}/groups`]: NO_GROUPS,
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

const accessNames = () =>
  within(screen.getByRole("list", { name: "People with access" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

// fails if: the Access tab drops the year of a grant made outside the current year
it("the Access tab includes the year of access granted in another year", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  renderPage({
    [GRANTS_URL]: {
      status: 200,
      body: { grants: [{ ...grantOf(BRUNO), grantedAt: new Date(2025, 9, 5, 10).toISOString() }] },
    },
  });

  const bruno = await screen.findByRole("listitem", { name: "Bruno Costa" });
  expect(within(bruno).getByText("Given by Ana Lima on Oct 5, 2025")).toBeVisible();
});

// fails if: an Owner is missing from the access list, a grant does not say who gave it and when, or the tabs do not
// count who has access and what the Collection holds
it("the Access tab lists the Owners first and then each person given access, by whom and when", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  renderPage({ [GRANTS_URL]: { status: 200, body: { grants: [grantOf(BRUNO)] } } });

  await waitFor(() => expect(accessNames()).toEqual(["Ana Lima", "Bruno Costa"]));
  const ana = screen.getByRole("listitem", { name: "Ana Lima" });
  expect(ana).toHaveTextContent("Owners always have access");
  expect(within(ana).queryByRole("button", { name: "Remove" })).toBeNull();
  expect(screen.getByRole("listitem", { name: "Bruno Costa" })).toHaveTextContent("Given by Ana Lima on Oct 5");
  expect(screen.getByRole("tab", { name: "Access · 2" })).toBeInTheDocument();
  // A real tab, with its panel, unlike the Library's filters (#479); it counts what the Collection holds.
  expect(screen.getByRole("tab", { name: "Content · 2" })).toHaveAttribute("aria-controls");
});

// fails if: a member made Owner after being given access shows twice, with Remove, or counts twice
it("an Owner who was given access before shows once, as an Owner, and counts once", async () => {
  const promoted = { ...BRUNO, role: "owner" as const };
  renderPage({
    "/api/members": { status: 200, body: { members: [ANA, promoted, GABRIELA], invites: [] } },
    [GRANTS_URL]: { status: 200, body: { grants: [grantOf(BRUNO), grantOf(GABRIELA)] } },
  });

  await waitFor(() => expect(accessNames()).toEqual(["Ana Lima", "Bruno Costa", "Gabriela Melo"]));
  const bruno = screen.getByRole("listitem", { name: "Bruno Costa" });
  expect(bruno).toHaveTextContent("Owners always have access");
  expect(within(bruno).queryByRole("button", { name: "Remove" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Access · 3" })).toBeInTheDocument();
});

// fails if: a failure to read who has access leaves the Skeleton for good, without the error nor a way to ask again
it("a failure to read who has access shows the error and Try again reads it again", async () => {
  renderPage({
    [GRANTS_URL]: [
      { status: 500, body: { type: "about:blank", title: "Internal error", status: 500, code: "internal" } },
      { status: 200, body: { grants: [grantOf(BRUNO)] } },
    ],
  });

  expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  await waitFor(() => expect(accessNames()).toEqual(["Ana Lima", "Bruno Costa"]));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Give access" })).toBeEnabled();
});

// fails if: Give access lists Owners, offers again who already has access, or the new grant does not reach the list
it("Give access lists the members, marks who already has access, and grants the person chosen", async () => {
  const { api } = renderPage({
    [GRANTS_URL]: [
      { status: 200, body: { grants: [grantOf(BRUNO)] } },
      { status: 200, body: { grants: [grantOf(BRUNO), grantOf(GABRIELA)] } },
    ],
    [`PUT ${GRANTS_URL}/${GABRIELA.userId}`]: { status: 204, body: null },
  });

  const giveAccess = await screen.findByRole("button", { name: "Give access" });
  await waitFor(() => expect(giveAccess).toBeEnabled());
  fireEvent.click(giveAccess);
  const dialog = await screen.findByRole("dialog", { name: "Give access to Product docs" });
  expect(within(dialog).queryByRole("checkbox", { name: /Ana Lima/ })).toBeNull();
  const bruno = within(dialog).getByRole("checkbox", { name: /Bruno Costa/ });
  expect(bruno).toBeChecked();
  expect(bruno).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Gabriela Melo/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(accessNames()).toEqual(["Ana Lima", "Bruno Costa", "Gabriela Melo"]));
  expect(api.requests).toContain(`PUT ${GRANTS_URL}/${GABRIELA.userId}`);
});

// fails if: removing the access skips the confirmation, or the person stays on the list after it
it("removing a person's access, after the confirmation, takes them off the list", async () => {
  const { api } = renderPage({
    [GRANTS_URL]: [
      { status: 200, body: { grants: [grantOf(BRUNO)] } },
      { status: 200, body: { grants: [] } },
    ],
    [`DELETE ${GRANTS_URL}/${BRUNO.userId}`]: { status: 204, body: null },
  });

  await waitFor(() => expect(accessNames()).toEqual(["Ana Lima", "Bruno Costa"]));
  fireEvent.click(
    within(screen.getByRole("listitem", { name: "Bruno Costa" })).getByRole("button", { name: "Remove" }),
  );
  const dialog = await screen.findByRole("alertdialog", { name: "Remove Bruno Costa's access?" });
  expect(dialog).toHaveTextContent(
    "Bruno Costa can't use Product docs or give it to agents anymore. You can give access again later.",
  );
  expect(api.requests).not.toContain(`DELETE ${GRANTS_URL}/${BRUNO.userId}`);
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove access" }));

  await waitFor(() => expect(accessNames()).toEqual(["Ana Lima"]));
  expect(api.requests).toContain(`DELETE ${GRANTS_URL}/${BRUNO.userId}`);
});

// fails if: a member sees the access list, Edit or Remove, or the page asks for what only Owners read
it("a member sees what the Collection picks and its Used by, without the access list nor actions", async () => {
  const { api } = renderPage({}, { ...DOCS, canManage: false });

  const content = await screen.findByRole("list", { name: "Content" });
  expect(
    within(content)
      .getAllByRole("listitem")
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual(["Roadmap", "Files"]);
  // #429: Used by is for whoever sees the Collection; Access stays the Owners'.
  await waitFor(() =>
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Content · 2",
      "Used by · 0",
      "What changed",
    ]),
  );
  expect(screen.queryByRole("button", { name: /Edit|Remove|Give access/ })).toBeNull();
  expect(wasRead(api.requests, GRANTS_URL)).toBe(false);
  expect(writes(api.requests)).toEqual([]);
});

// fails if: the address of a Collection the person cannot see reveals that it exists
it("a Collection the person has no access to reads Page not found", async () => {
  const { went } = renderPage({
    [`/api/collections/${DOCS.id}`]: {
      status: 404,
      body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" },
    },
  });

  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
  expect(screen.queryByText("Product docs")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Go to Collections" }));
  expect(went).toEqual(["back"]);
});

// fails if: a Collection page has no retry or retry cannot clear the failed initial reading
it("a Collection page retries its failed reading", async () => {
  const collection = { ...DOCS, canManage: false };
  const { api } = renderPage(
    {
      [`/api/collections/${DOCS.id}`]: [
        { status: 503, body: {} },
        { status: 200, body: collection },
      ],
    },
    collection,
  );
  await screen.findByRole("alert");
  const before = api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Product docs" });
  expect(screen.queryByRole("alert")).toBeNull();
  // fails if: retry reads anything beyond this failed Collection detail
  expect(api.requests.slice(before)).toEqual([`GET /api/collections/${DOCS.id}`]);
});

// fails if: the Access tab permits two retries while its grants reading is still pending
it("a grants retry waits for its answer before allowing another attempt", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderPage({ [GRANTS_URL]: [{ status: 503, body: {} }, held.promise] });
  const retry = await screen.findByRole("button", { name: "Try again" });
  fireEvent.click(retry);
  await waitFor(() => expect(api.requests.filter((call) => call === `GET ${GRANTS_URL}`)).toHaveLength(2));
  expect(retry).toBeDisabled();
  fireEvent.click(retry);
  await act(async () => {
    held.resolve({ status: 200, body: { grants: [grantOf(BRUNO)] } });
    await held.promise;
  });
  await screen.findByRole("listitem", { name: "Bruno Costa" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.requests.filter((call) => call === `GET ${GRANTS_URL}`)).toHaveLength(2);
});

// fails if: changing Collection keeps the old content, grants, or retry while the new detail is pending
it.each(["loaded", "failed", "grant-failed"])(
  "a Collection key change clears the previous %s result while waiting",
  async (previous) => {
    const next = { ...DOCS, id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c2", name: "Next collection" };
    const held = Promise.withResolvers<{ status: number; body: unknown }>();
    const heldGrants = Promise.withResolvers<{ status: number; body: unknown }>();
    const api = fakeApiFetch({
      [`/api/collections/${DOCS.id}`]: previous !== "failed" ? { status: 200, body: DOCS } : { status: 503, body: {} },
      [`/api/collections/${next.id}`]: [held.promise, { status: 200, body: next }],
      [GRANTS_URL]:
        previous === "grant-failed" ? { status: 503, body: {} } : { status: 200, body: { grants: [grantOf(BRUNO)] } },
      [`/api/collections/${next.id}/grants`]: heldGrants.promise,
      "/api/library/data-sources": DATA_SOURCES,
      "/api/members": MEMBERS,
      [`/api/collections/${DOCS.id}/groups`]: NO_GROUPS,
      [`/api/collections/${next.id}/groups`]: NO_GROUPS,
    });
    const props = {
      client: createApiClient({ fetch: api.fetch }),
      failureText: () => "Couldn't load this.",
      onSignedOut: () => undefined,
      onBack: () => undefined,
      onEdit: () => undefined,
      onRemoved: () => undefined,
      onOpenRoom: () => undefined,
    };
    const view = render(<CollectionPage {...props} collectionId={DOCS.id} />);
    if (previous === "loaded") await screen.findByRole("listitem", { name: "Bruno Costa" });
    else if (previous === "grant-failed") await screen.findByRole("button", { name: "Try again" });
    else await screen.findByRole("alert");
    view.rerender(<CollectionPage {...props} collectionId={next.id} />);
    expect(screen.queryByRole("heading", { name: "Product docs" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(view.container.querySelector('[data-slot="skeleton"]')).toBeVisible();
    await act(async () => held.resolve({ status: 503, body: {} }));
    await screen.findByRole("alert");
    const before = api.requests.length;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { name: "Next collection" });
    expect(api.requests[before]).toBe(`GET /api/collections/${next.id}`);
    expect(api.requests.slice(before)).not.toContain(`GET /api/collections/${DOCS.id}`);
    expect(screen.queryByRole("listitem", { name: "Bruno Costa" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(view.container.querySelector('[data-slot="skeleton"]')).toBeVisible();
    await act(async () => heldGrants.resolve({ status: 200, body: { grants: [] } }));
  },
);

const LAUNCH = { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a4d1", name: "Launch" };
const PRICING = { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a4d2", name: "Pricing" };
const ROOMS_URL = `/api/collections/${DOCS.id}/rooms`;

// fails if: Used by leaves out a Room the person is in, names one they are not in instead of counting it, counts
// them in the singular, shows an error or the empty state beside them, or a Room's name does not open that Room (#429)
it("Used by names the Rooms the person is in, counts the others, and opens a Room", async () => {
  const { went } = renderPage({ [ROOMS_URL]: { status: 200, body: { rooms: [LAUNCH, PRICING], otherRooms: 2 } } });

  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Used by · 4" }), { button: 0 });
  const rooms = await screen.findByRole("list", { name: "Rooms with this Collection" });
  expect(
    within(rooms)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Launch", "Pricing"]);
  expect(screen.getByText("2 other Rooms you're not in")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("heading", { name: "Not in a Room yet" })).toBeNull();
  expect(fireEvent.click(within(rooms).getByRole("link", { name: "Pricing" }))).toBe(false);
  expect(went).toEqual([`room ${PRICING.id}`]);
});

// fails if: a Collection in no Room shows an empty list or a count instead of saying so
it("Used by of a Collection in no Room says it is not in a Room yet", async () => {
  renderPage({});

  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Used by · 0" }), { button: 0 });
  expect(await screen.findByRole("heading", { name: "Not in a Room yet" })).toBeVisible();
  expect(screen.getByText("A Room uses it once an agent that knows it is added there.")).toBeVisible();
  expect(screen.queryByRole("list", { name: "Rooms with this Collection" })).toBeNull();
  expect(screen.queryByText(/other Room/)).toBeNull();
});

// fails if: a failed reading of Used by takes the page down, or Try again does not read it again and clear the error
it("a failure to read Used by stays in its tab, and Try again reads it again", async () => {
  const { api } = renderPage({
    [ROOMS_URL.replace(/rooms$/, "agents")]: { status: 200, body: { agents: [], otherAgents: 0 } },
    [ROOMS_URL]: [
      { status: 503, body: {} },
      { status: 200, body: { rooms: [LAUNCH], otherRooms: 0 } },
    ],
  });

  expect(await screen.findByRole("heading", { name: "Product docs" })).toBeVisible();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Used by" }), { button: 0 });
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Could not reach Agora.");
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  const rooms = await screen.findByRole("list", { name: "Rooms with this Collection" });
  expect(within(rooms).getByRole("link", { name: "Launch" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.requests.filter((request) => request === `GET ${ROOMS_URL}`)).toHaveLength(2);
});

// fails if: Used by keeps the Rooms of the Collection opened before instead of reading the new one's
it("another Collection reads its own Used by", async () => {
  const next = { ...DOCS, id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c3", name: "Next collection" };
  const api = fakeApiFetch({
    [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS },
    [`/api/collections/${next.id}`]: { status: 200, body: next },
    [GRANTS_URL]: { status: 200, body: { grants: [] } },
    [`/api/collections/${next.id}/grants`]: { status: 200, body: { grants: [] } },
    [ROOMS_URL.replace(/rooms$/, "agents")]: { status: 200, body: { agents: [], otherAgents: 0 } },
    [ROOMS_URL]: { status: 200, body: { rooms: [LAUNCH], otherRooms: 0 } },
    [`/api/collections/${next.id}/agents`]: { status: 200, body: { agents: [], otherAgents: 0 } },
    [`/api/collections/${next.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`/api/collections/${next.id}/groups`]: NO_GROUPS,
    "/api/library/data-sources": DATA_SOURCES,
    "/api/members": MEMBERS,
  });
  const props = {
    client: createApiClient({ fetch: api.fetch }),
    failureText: () => "Could not reach Agora.",
    onSignedOut: () => undefined,
    onBack: () => undefined,
    onEdit: () => undefined,
    onRemoved: () => undefined,
    onOpenRoom: () => undefined,
  };
  const view = render(<CollectionPage {...props} collectionId={DOCS.id} />);
  await screen.findByRole("tab", { name: "Used by · 1" });
  view.rerender(<CollectionPage {...props} collectionId={next.id} />);

  await screen.findByRole("tab", { name: "Used by · 0" });
  expect(api.requests).toContain(`GET /api/collections/${next.id}/rooms`);
});

// fails if: a maintainer is sent to the workspace's source tree or can remove the Collection
it("a maintainer sees the audience and description and manages access without global Library actions", async () => {
  const { api } = renderPage(
    {
      [`/api/collections/${DOCS.id}/people`]: { status: 200, body: { people: [ANA, BRUNO, GABRIELA] } },
      [GRANTS_URL]: { status: 200, body: { grants: [{ ...grantOf(BRUNO), role: "maintainer" }] } },
    },
    {
      ...DOCS,
      audience: "open",
      description: "Policies for everyone",
      canManageContent: false,
      maintainers: [{ id: BRUNO.userId, name: BRUNO.name }],
    },
  );
  await screen.findByRole("heading", { name: "Product docs" });
  expect(screen.queryByText("Policies for everyone")).toBeInTheDocument();
  expect(screen.getByText("Open to everyone")).toBeInTheDocument();
  expect(within(screen.getByRole("banner")).queryByRole("button", { name: "Remove" })).toBeNull();
  expect(wasRead(api.requests, "/api/library/data-sources")).toBe(false);
  expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  await screen.findByRole("listitem", { name: "Bruno Costa" });
  expect(screen.getByRole("combobox", { name: "Role for Bruno Costa" })).toHaveValue("maintainer");
});

// fails if: removing an individual role from an open Collection promises to remove reading granted to everyone
it.each(["reader", "maintainer"] as const)(
  "removing an open Collection's %s explains that reading stays open",
  async (role) => {
    const grant = { ...grantOf(BRUNO), role };
    const collection = { ...DOCS, audience: "open" as const, maintainers: [{ id: BRUNO.userId, name: BRUNO.name }] };
    const { api } = renderPage({ [GRANTS_URL]: { status: 200, body: { grants: [grant] } } }, collection);
    const person = await screen.findByRole("listitem", { name: "Bruno Costa" });
    fireEvent.click(within(person).getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveAccessibleName("Remove Bruno Costa's role?");
    expect(dialog).toHaveTextContent(
      "Bruno Costa's individual role in Product docs will be removed. They can still read it and give it to agents because it is open to everyone in this workspace.",
    );
    expect(within(dialog).getByRole("button", { name: "Remove role" })).toBeInTheDocument();
    expect(api.requests).not.toContain(`DELETE ${GRANTS_URL}/${BRUNO.userId}`);
  },
);

// fails if: a revoked maintainer disappears from Access but remains named in the Collection header
it("revoking a maintainer refreshes Maintained by from the Collection", async () => {
  const collection = { ...DOCS, audience: "open" as const, maintainers: [{ id: BRUNO.userId, name: BRUNO.name }] };
  const { api } = renderPage(
    {
      [`/api/collections/${DOCS.id}`]: [
        { status: 200, body: collection },
        { status: 200, body: { ...collection, maintainers: [] } },
      ],
      [GRANTS_URL]: [
        { status: 200, body: { grants: [{ ...grantOf(BRUNO), role: "maintainer" }] } },
        { status: 200, body: { grants: [] } },
      ],
      [`DELETE ${GRANTS_URL}/${BRUNO.userId}`]: { status: 204, body: null },
    },
    collection,
  );
  expect(await screen.findByText("Maintained by Bruno Costa")).toBeInTheDocument();
  const person = await screen.findByRole("listitem", { name: "Bruno Costa" });
  fireEvent.click(within(person).getByRole("button", { name: "Remove" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: /Remove (role|access)/ }));
  await waitFor(() => expect(screen.queryByText("Maintained by Bruno Costa")).toBeNull());
  expect(api.requests.filter((request) => request === `GET /api/collections/${DOCS.id}`)).toHaveLength(2);
});

// fails if: a maintainer removes their own role but keeps Edit or Access actions until navigation
it("removing one's own role from an open Collection refreshes management while preserving reading", async () => {
  const collection = {
    ...DOCS,
    canManageContent: false,
    audience: "open" as const,
    maintainers: [{ id: BRUNO.userId, name: BRUNO.name }],
  };
  renderPage(
    {
      [`/api/collections/${DOCS.id}`]: [
        { status: 200, body: collection },
        { status: 200, body: { ...collection, canManage: false, maintainers: [] } },
      ],
      [`/api/collections/${DOCS.id}/people`]: { status: 200, body: { people: [ANA, BRUNO, GABRIELA] } },
      [GRANTS_URL]: { status: 200, body: { grants: [{ ...grantOf(BRUNO), role: "maintainer" }] } },
      [`DELETE ${GRANTS_URL}/${BRUNO.userId}`]: { status: 204, body: null },
    },
    collection,
  );
  const person = await screen.findByRole("listitem", { name: "Bruno Costa" });
  fireEvent.click(within(person).getByRole("button", { name: "Remove" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: /Remove (role|access)/ }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(screen.queryByRole("button", { name: "Edit" })).toBeNull());
  expect(screen.getByRole("heading", { name: "Product docs" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Give access" })).toBeNull();
  expect(screen.queryByRole("tab", { name: "Access" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Content · 2" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tabpanel")).toContainElement(screen.getByRole("list", { name: "Content" }));
  expect(screen.queryByText("Maintained by Bruno Costa")).toBeNull();
});

// fails if: a maintainer browses global membership/sources or cannot retry scoped candidates after a failure
it("a maintainer retries scoped candidates while keeping global Library administration unread", async () => {
  const scoped = {
    ...DOCS,
    canManageContent: false,
    audience: "open" as const,
    maintainers: [{ id: BRUNO.userId, name: BRUNO.name }],
  };
  const { api } = renderPage(
    {
      [GRANTS_URL]: { status: 200, body: { grants: [{ ...grantOf(BRUNO), role: "maintainer" }] } },
      [`/api/collections/${DOCS.id}/people`]: [
        { status: 500, body: {} },
        { status: 200, body: { people: [ANA, BRUNO, GABRIELA] } },
      ],
    },
    scoped,
  );
  expect(await screen.findByText("Could not reach Agora.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Give access" })).toBeEnabled());
  expect(api.requests.filter((r) => r === `GET /api/collections/${DOCS.id}/people`)).toHaveLength(2);
  expect(api.requests).not.toContain("GET /api/members");
  expect(api.requests).not.toContain("GET /api/library/data-sources");
  expect(screen.getByRole("tab", { name: "Access" })).toBeVisible();
  expect(screen.queryByText(/Only Owners have access to/)).toBeNull();
});
// fails if: role changes do not PATCH the selected person, refresh the grant/header or explain failures
it("changing a role refreshes access and the maintainer header", async () => {
  const updated = {
    ...DOCS,
    maintainers: [
      { id: BRUNO.userId, name: BRUNO.name },
      { id: GABRIELA.userId, name: GABRIELA.name },
    ],
  };
  const { api } = renderPage({
    [`/api/collections/${DOCS.id}`]: [
      { status: 200, body: DOCS },
      { status: 200, body: updated },
    ],
    [GRANTS_URL]: [
      { status: 200, body: { grants: [{ ...grantOf(BRUNO), role: "reader" }] } },
      { status: 200, body: { grants: [{ ...grantOf(BRUNO), role: "maintainer" }] } },
    ],
    [`PATCH /api/collections/${DOCS.id}/grants/${BRUNO.userId}`]: { status: 204, body: null },
  });
  fireEvent.change(await screen.findByRole("combobox", { name: "Role for Bruno Costa" }), {
    target: { value: "maintainer" },
  });
  expect(await screen.findByText("Maintained by Bruno Costa, Gabriela Melo")).toBeVisible();
  expect(await screen.findByRole("combobox", { name: "Role for Bruno Costa" })).toHaveValue("maintainer");
  expect(writes(api.requests)).toEqual([`PATCH /api/collections/${DOCS.id}/grants/${BRUNO.userId}`]);
  expect(api.bodies).toEqual([{ role: "maintainer" }]);
});

// fails if: a role change that removes Access replaces another already selected Collection tab
it("keeps Used by selected when a pending role change removes Access", async () => {
  const pending = Promise.withResolvers<{ status: number; body: unknown }>();
  const updated = { ...DOCS, canManage: false, maintainers: [] };
  renderPage({
    [`/api/collections/${DOCS.id}`]: [
      { status: 200, body: DOCS },
      { status: 200, body: updated },
    ],
    [GRANTS_URL]: [
      { status: 200, body: { grants: [{ ...grantOf(BRUNO), role: "maintainer" }] } },
      { status: 200, body: { grants: [{ ...grantOf(BRUNO), role: "reader" }] } },
    ],
    [`PATCH /api/collections/${DOCS.id}/grants/${BRUNO.userId}`]: pending.promise,
  });

  fireEvent.change(await screen.findByRole("combobox", { name: "Role for Bruno Costa" }), {
    target: { value: "reader" },
  });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Used by · 0" }), { button: 0 });
  await screen.findByRole("heading", { name: "Not in a Room yet" });

  await act(async () => pending.resolve({ status: 204, body: null }));
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: "Used by · 0" })).toHaveAttribute("aria-selected", "true"),
  );
  expect(screen.getByRole("tabpanel")).toContainElement(screen.getByRole("heading", { name: "Not in a Room yet" }));
});
// fails if: a refusal or transport failure in a role change is lost, or an ended session is not followed by sign-out
it.each([
  [
    {
      status: 403,
      body: {
        type: "about:blank",
        status: 403,
        code: "forbidden",
        title: "Cannot change role",
        detail: "Ask the Owner.",
      },
    },
    "Ask the Owner.",
  ],
  [{ status: 500, body: {} }, "Could not reach Agora."],
] as const)("role change failure %j is shown", async (reply, message) => {
  renderPage({
    [GRANTS_URL]: { status: 200, body: { grants: [{ ...grantOf(BRUNO), role: "reader" }] } },
    [`PATCH /api/collections/${DOCS.id}/grants/${BRUNO.userId}`]: reply,
  });
  fireEvent.change(await screen.findByRole("combobox", { name: "Role for Bruno Costa" }), {
    target: { value: "maintainer" },
  });
  expect(await screen.findByText(message)).toBeVisible();
});
// fails if: assigning Maintainer uses the old reader grant endpoint or loses the chosen role
it("Give access assigns a Maintainer through PATCH and refreshes the header", async () => {
  const changed = { ...DOCS, maintainers: [{ id: GABRIELA.userId, name: GABRIELA.name }] };
  const { api } = renderPage({
    [`/api/collections/${DOCS.id}`]: [
      { status: 200, body: DOCS },
      { status: 200, body: changed },
    ],
    [GRANTS_URL]: { status: 200, body: { grants: [] } },
    [`PATCH /api/collections/${DOCS.id}/grants/${GABRIELA.userId}`]: { status: 204, body: null },
  });
  const button = await screen.findByRole("button", { name: "Give access" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  const dialog = await screen.findByRole("dialog", { name: "Give access to Product docs" });
  fireEvent.change(within(dialog).getByRole("combobox", { name: "Access role" }), { target: { value: "maintainer" } });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Gabriela Melo/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));
  expect(await screen.findByText("Maintained by Gabriela Melo")).toBeVisible();
  expect(api.bodies).toEqual([{ role: "maintainer" }]);
});
// fails if: an Owner cannot open removal, or empty metadata creates misleading description/maintainer paragraphs
it("opens removal and preserves semantic description and multiple maintainer names", async () => {
  const { went } = renderPage(
    {
      [GRANTS_URL]: { status: 200, body: { grants: [] } },
      [`DELETE /api/collections/${DOCS.id}`]: { status: 204, body: null },
    },
    {
      ...DOCS,
      description: "Read this first",
      audience: "restricted",
      maintainers: [
        { id: BRUNO.userId, name: BRUNO.name },
        { id: GABRIELA.userId, name: GABRIELA.name },
      ],
    },
  );
  expect((await screen.findByText("Read this first")).tagName).toBe("P");
  expect(screen.getByText("Maintained by Bruno Costa, Gabriela Melo").tagName).toBe("P");
  expect(screen.getByText("Restricted")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Remove Product docs?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(went).toContain("removed"));
});

// fails if: legacy absent description/audience/maintainers creates empty paragraphs, or member email is discarded
it("keeps legacy headers free of empty metadata and shows the actual grant email", async () => {
  renderPage({ [GRANTS_URL]: { status: 200, body: { grants: [grantOf(BRUNO)] } } });
  const bruno = await screen.findByRole("listitem", { name: "Bruno Costa" });
  expect(within(bruno).getByText("bruno@acme.com")).toBeVisible();
  expect([...document.querySelectorAll("p")].filter((element) => element.textContent === "")).toEqual([]);
});
// fails if: closing Give access or either removal leaves it mounted, or a dismissed revoke error leaks into the next confirmation
it("cancels access and removal dialogs and clears the previous revoke error", async () => {
  const { api } = renderPage({
    [GRANTS_URL]: { status: 200, body: { grants: [grantOf(BRUNO)] } },
    [`DELETE ${GRANTS_URL}/${BRUNO.userId}`]: { status: 500, body: {} },
  });
  const give = await screen.findByRole("button", { name: "Give access" });
  await waitFor(() => expect(give).toBeEnabled());
  fireEvent.click(give);
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Remove" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  const bruno = screen.getByRole("listitem", { name: "Bruno Costa" });
  fireEvent.click(within(bruno).getByRole("button", { name: "Remove" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove access" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  fireEvent.click(within(bruno).getByRole("button", { name: "Remove" }));
  expect(within(await screen.findByRole("alertdialog")).queryByRole("alert")).toBeNull();
  expect(writes(api.requests)).toEqual([`DELETE ${GRANTS_URL}/${BRUNO.userId}`]);
});

// fails if: a pending grant removal allows changes or another confirmation before it completes
it("holds the access confirmation while removal is pending", async () => {
  const reply = Promise.withResolvers<{ status: number; body: unknown }>();
  renderPage({
    [GRANTS_URL]: [
      { status: 200, body: { grants: [{ ...grantOf(BRUNO), role: "reader" }] } },
      { status: 200, body: { grants: [] } },
    ],
    [`DELETE ${GRANTS_URL}/${BRUNO.userId}`]: reply.promise,
  });
  const row = await screen.findByRole("listitem", { name: "Bruno Costa" });
  fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove access" }));
  expect(within(dialog).getByRole("status")).toHaveTextContent("Removing access…");
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(within(row).getByRole("combobox", { name: "Role for Bruno Costa", hidden: true })).toBeDisabled();
  await act(async () => {
    reply.resolve({ status: 204, body: null });
  });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

// fails if: a previous candidate list/error remains available while the next Collection's candidates are pending
it.each(["loaded", "failed"] as const)(
  "clears previously %s scoped candidates when another Collection opens",
  async (initial) => {
    const next = {
      ...DOCS,
      id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c2",
      name: "Next docs",
      canManageContent: false,
    };
    const pending = Promise.withResolvers<{ status: number; body: unknown }>();
    const nextGrants = Promise.withResolvers<{ status: number; body: unknown }>();
    const api = fakeApiFetch({
      [`/api/collections/${DOCS.id}`]: { status: 200, body: { ...DOCS, canManageContent: false } },
      [`/api/collections/${next.id}`]: { status: 200, body: next },
      [GRANTS_URL]: { status: 200, body: { grants: [] } },
      [`/api/collections/${next.id}/grants`]: nextGrants.promise,
      [`/api/collections/${DOCS.id}/people`]:
        initial === "failed" ? { status: 500, body: {} } : { status: 200, body: { people: [ANA, BRUNO] } },
      [`/api/collections/${next.id}/people`]: pending.promise,
      [`/api/collections/${DOCS.id}/agents`]: { status: 200, body: { agents: [], otherAgents: 0 } },
      [`/api/collections/${DOCS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
      [`/api/collections/${DOCS.id}/groups`]: NO_GROUPS,
      [`/api/collections/${next.id}/agents`]: { status: 200, body: { agents: [], otherAgents: 0 } },
      [`/api/collections/${next.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
      [`/api/collections/${next.id}/groups`]: NO_GROUPS,
    });
    const props = {
      client: createApiClient({ fetch: api.fetch }),
      failureText: () => "Old candidates failed.",
      onSignedOut: () => undefined,
      onBack: () => undefined,
      onEdit: () => undefined,
      onRemoved: () => undefined,
      onOpenRoom: () => undefined,
    };
    const view = render(<CollectionPage {...props} collectionId={DOCS.id} />);
    if (initial === "failed") expect(await screen.findByText("Old candidates failed.")).toBeVisible();
    else await waitFor(() => expect(screen.getByRole("button", { name: "Give access" })).toBeEnabled());
    view.rerender(<CollectionPage {...props} collectionId={next.id} />);
    expect(await screen.findByRole("heading", { name: "Next docs" })).toBeVisible();
    await act(async () => {
      nextGrants.resolve({ status: 200, body: { grants: [] } });
    });
    expect(screen.queryByText("Old candidates failed.")).toBeNull();
    expect(screen.getByRole("button", { name: "Give access" })).toBeDisabled();
    expect(screen.queryByRole("list", { name: "People with access" })).toBeNull();
    await act(async () => {
      pending.resolve({ status: 200, body: { people: [BRUNO] } });
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Give access" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Give access" }));
    expect(await screen.findByRole("checkbox", { name: /Bruno Costa/ })).toBeVisible();
    expect(api.requests).not.toContain("GET /api/members");
    expect(api.requests).not.toContain("GET /api/library/data-sources");
  },
);

// fails if: an absent grant author produces an empty attribution instead of identifying the former member
it("attributes access granted by a former member", async () => {
  renderPage({
    [GRANTS_URL]: { status: 200, body: { grants: [{ ...grantOf(BRUNO), grantedBy: { id: ANA.userId, name: null } }] } },
  });
  expect(await screen.findByText(/Given by a former member on/)).toBeVisible();
});
// fails if: Give access is enabled while the list of existing grants is still being read
it("waits for existing access before offering to give more", async () => {
  const pending = Promise.withResolvers<{ status: number; body: unknown }>();
  const members = Promise.withResolvers<{ status: number; body: unknown }>();
  renderPage({ [GRANTS_URL]: pending.promise, "/api/members": members.promise });
  await screen.findByRole("heading", { name: "Product docs" });
  await act(async () => {
    members.resolve(MEMBERS);
  });
  expect(screen.getByRole("button", { name: "Give access" })).toBeDisabled();
  await act(async () => {
    pending.resolve({ status: 200, body: { grants: [] } });
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "Give access" })).toBeEnabled());
});
// fails if: source results are never published or the previous client's result leaks into the next pending read
it("resets source names before reading from a changed client", async () => {
  const pending = Promise.withResolvers<{ status: number; body: unknown }>();
  const routes = {
    [`/api/collections/${DOCS.id}`]: { status: 200, body: DOCS },
    [GRANTS_URL]: { status: 200, body: { grants: [] } },
    "/api/members": MEMBERS,
    [`/api/collections/${DOCS.id}/agents`]: { status: 200, body: { agents: [], otherAgents: 0 } },
    [`/api/collections/${DOCS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`/api/collections/${DOCS.id}/groups`]: NO_GROUPS,
  };
  const first = fakeApiFetch({ ...routes, "/api/library/data-sources": DATA_SOURCES });
  const next = fakeApiFetch({ ...routes, "/api/library/data-sources": pending.promise });
  const props = {
    collectionId: DOCS.id,
    failureText: () => "Could not reach Agora.",
    onSignedOut: () => undefined,
    onBack: () => undefined,
    onEdit: () => undefined,
    onRemoved: () => undefined,
    onOpenRoom: () => undefined,
  };
  const view = render(<CollectionPage {...props} client={createApiClient({ fetch: first.fetch })} />);
  expect(await screen.findByText("From Notion and Files · 2 items")).toBeVisible();
  view.rerender(<CollectionPage {...props} client={createApiClient({ fetch: next.fetch })} />);
  await screen.findByRole("heading", { name: "Product docs" });
  expect(screen.queryByText("From Notion and Files · 2 items")).toBeNull();
  expect(screen.getByText("2 items")).toBeVisible();
  await act(async () => {
    pending.resolve({ status: 200, body: { dataSources: [{ id: NOTION, name: "Renamed source", kind: "notion" }] } });
  });
  expect(await screen.findByText("From Renamed source · 2 items")).toBeVisible();
});

// fails if: a failed reading keeps announcing loading, or a pending reading has no accessible loading state
it("announces loading only while the Collection reading is pending", async () => {
  const pending = Promise.withResolvers<{ status: number; body: unknown }>();
  renderPage({ [`/api/collections/${DOCS.id}`]: pending.promise });
  expect(await screen.findByRole("status", { name: "Loading Collection" })).toBeVisible();
  await act(async () => {
    pending.resolve({ status: 500, body: {} });
  });
  expect(await screen.findByRole("button", { name: "Try again" })).toBeVisible();
  expect(screen.queryByRole("status", { name: "Loading Collection" })).toBeNull();
});

// fails if: the Company's page offers Remove or Restrict access, or loses Edit for its description and access
it("the Company's page keeps Edit and Access and offers neither Remove nor Restrict access", async () => {
  renderPage(
    { [GRANTS_URL]: { status: 200, body: { grants: [] } } },
    { ...DOCS, name: "Company", audience: "open", canManageContent: true, isCompany: true },
  );
  expect(await screen.findByRole("heading", { name: "Company" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "Access" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  expect(await screen.findByRole("button", { name: "Give access" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Restrict access" })).toBeNull();
});

function deferred() {
  let resolve!: (reply: { status: number; body: unknown }) => void;
  const promise = new Promise<{ status: number; body: unknown }>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A click on the dimmed page around the dialog, as Radix sees it: a pointer down and then the click. */
async function clickOutside() {
  // Radix starts listening for outside pointers one task after the dialog opens; a click before that is ignored.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const overlay = document.querySelector('[data-slot="dialog-overlay"]');
  if (!overlay) throw new Error("expected the dialog overlay");
  fireEvent.pointerDown(overlay, { button: 0 });
  fireEvent.click(overlay, { button: 0 });
}

/** The Close of the dialog's footer, after its X, which has the same name. */
function footerClose() {
  const [, footer] = screen.getAllByRole("button", { name: "Close" });
  if (!footer) throw new Error("expected the footer's Close");
  return footer;
}

const NOBODY = { status: 200, body: { people: [], agents: [] } };
const OPEN_DOCS: CollectionResponse = { ...DOCS, audience: "open", maintainers: [] };
const IMPACT_URL = `/api/collections/${DOCS.id}/audience-impact`;
const AUDIENCE_URL = `PUT /api/collections/${DOCS.id}/audience`;
const HR = { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a4d1", name: "HR" };
const IMPACT = {
  status: 200,
  body: {
    people: [
      { id: BRUNO.userId, name: BRUNO.name, rooms: [HR], otherRooms: 1 },
      { id: GABRIELA.userId, name: GABRIELA.name, rooms: [], otherRooms: 0 },
    ],
    agents: [{ id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a4e1", name: "Iris" }],
  },
};

async function openRestrict() {
  const restrict = await screen.findByRole("button", { name: "Restrict access" });
  fireEvent.click(restrict);
  return screen.findByRole("dialog", { name: "Restrict Product docs?" });
}

// fails if: restricting skips the impact, hides who loses access, where they are suspended or the agents, or sends
// who keeps reading and who stops in the wrong lists (ADR-0104)
it("restricting an open Collection shows its impact and sends who keeps reading and who loses access", async () => {
  const { api } = renderPage(
    {
      [GRANTS_URL]: { status: 200, body: { grants: [] } },
      [IMPACT_URL]: IMPACT,
      [AUDIENCE_URL]: { status: 204, body: null },
    },
    OPEN_DOCS,
  );

  const dialog = await openRestrict();
  expect(dialog).toHaveTextContent(
    "Only Owners, maintainers and people given access will read it. Check who keeps reading.",
  );
  const bruno = await within(dialog).findByRole("checkbox", { name: /Bruno Costa/ });
  expect(bruno).not.toBeChecked();
  expect(within(dialog).getByText("Loses access · suspended in HR and 1 other Room")).toBeVisible();
  expect(within(dialog).getByText("Loses access")).toBeVisible();
  expect(dialog).toHaveTextContent(
    "Agents that know it: Iris. In each Room, they only answer with what every member can read.",
  );
  expect(dialog).toHaveTextContent("2 people lose access. Owners and maintainers keep it.");
  // Unchecking one person keeps the others checked.
  fireEvent.click(bruno);
  const gabriela = within(dialog).getByRole("checkbox", { name: /Gabriela Melo/ });
  fireEvent.click(gabriela);
  expect(gabriela).toBeChecked();
  fireEvent.click(gabriela);
  expect(gabriela).not.toBeChecked();
  expect(bruno).toBeChecked();
  expect(within(dialog).getByText("Keeps reading · given access")).toBeVisible();
  expect(dialog).toHaveTextContent("1 person loses access. Owners and maintainers keep it.");
  expect(writes(api.requests)).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(writes(api.requests)).toEqual([AUDIENCE_URL]);
  expect(api.bodies).toEqual([
    { audience: "restricted", keepUserIds: [BRUNO.userId], removeUserIds: [GABRIELA.userId] },
  ]);
  await waitFor(() =>
    expect(api.requests.filter((request) => request === `GET /api/collections/${DOCS.id}`)).toHaveLength(2),
  );
  // Opened again, nothing is checked from the last time, and the list is ready to change.
  const again = await openRestrict();
  const reopened = await within(again).findByRole("checkbox", { name: /Bruno Costa/ });
  expect(reopened).not.toBeChecked();
  expect(reopened).toBeEnabled();
});

// fails if: a refusal because someone else would lose access is not said, or the impact is not read again
it("a restriction refused because who reads it changed says so and reads the impact again", async () => {
  const second = deferred();
  const changed = {
    type: "about:blank",
    title: "Who reads this Collection changed",
    status: 409,
    code: "audience_impact_changed",
    detail: "Review who loses access again before restricting it.",
  };
  const { api } = renderPage(
    {
      [GRANTS_URL]: { status: 200, body: { grants: [] } },
      [IMPACT_URL]: [IMPACT, NOBODY, NOBODY],
      [AUDIENCE_URL]: [{ status: 409, body: changed }, second.promise],
    },
    OPEN_DOCS,
  );

  const dialog = await openRestrict();
  await within(dialog).findByRole("checkbox", { name: /Bruno Costa/ });
  fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Review who loses access again before restricting it.",
  );
  await waitFor(() => expect(within(dialog).queryByRole("checkbox", { name: /Bruno Costa/ })).toBeNull());
  expect(within(dialog).queryByRole("group", { name: "People who read it now" })).toBeNull();
  expect(dialog).toHaveTextContent("Nobody else loses access. Owners and maintainers keep it.");
  expect(dialog).toHaveTextContent("No agent knows it.");
  expect(api.requests.filter((request) => request === `GET ${IMPACT_URL}`)).toHaveLength(2);
  // Another try replaces the error with the one on its way, until it answers.
  fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));
  expect(await within(dialog).findByRole("status")).toHaveTextContent("Restricting…");
  second.resolve({ status: 409, body: changed });
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Review who loses access again");
  expect(api.bodies).toEqual([
    { audience: "restricted", keepUserIds: [], removeUserIds: [BRUNO.userId, GABRIELA.userId] },
    { audience: "restricted", keepUserIds: [], removeUserIds: [] },
  ]);
});

// fails if: the impact cannot be read and the dialog offers to restrict anyway, or Try again does not read it
it("a failure to read the impact offers only Close and Try again, which reads it again", async () => {
  renderPage(
    {
      [GRANTS_URL]: { status: 200, body: { grants: [] } },
      [IMPACT_URL]: [
        { status: 500, body: { type: "about:blank", title: "Internal error", status: 500, code: "internal" } },
        IMPACT,
      ],
    },
    OPEN_DOCS,
  );

  const dialog = await openRestrict();
  expect(await within(dialog).findByText("Could not reach Agora.")).toBeVisible();
  expect(within(dialog).queryByRole("button", { name: "Restrict" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));

  expect(await within(dialog).findByRole("checkbox", { name: /Gabriela Melo/ })).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Restrict" })).toBeEnabled();
});

// fails if: opening a restricted Collection skips the confirmation or sends anything but the open audience
it("opening a restricted Collection asks first and then opens it to everyone", async () => {
  const restricted: CollectionResponse = { ...DOCS, audience: "restricted", maintainers: [] };
  const { api } = renderPage(
    {
      [GRANTS_URL]: { status: 200, body: { grants: [] } },
      [AUDIENCE_URL]: { status: 204, body: null },
    },
    restricted,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Open to everyone" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Open Product docs to everyone?" });
  expect(dialog).toHaveTextContent(
    "Everyone in this workspace, including people who join later, can read it and give it to their agents. People and agents suspended only for lacking it come back.",
  );
  expect(writes(api.requests)).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Open to everyone" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(api.bodies).toEqual([{ audience: "open" }]);
  expect(api.requests).not.toContain(`GET ${IMPACT_URL}`);
});

// fails if: a reader is offered to change the audience
it("a member who only reads the Collection is not offered to change its audience", async () => {
  renderPage({}, { ...OPEN_DOCS, canManage: false });

  expect(await screen.findByRole("tab", { name: "Content · 2" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Restrict access" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open to everyone" })).toBeNull();
});

const PROBLEM = (status: number, code: string, detail: string) => ({
  status,
  body: { type: "about:blank", title: "Refused", status, code, detail },
});

// fails if: closing keeps who was checked or the impact read before, or a closed dialog keeps reading it
it("closing forgets who was checked and the impact, which is read again, and stops a reading on its way", async () => {
  const failed = deferred();
  const fresh = deferred();
  const { api } = renderPage(
    {
      [GRANTS_URL]: { status: 200, body: { grants: [] } },
      [IMPACT_URL]: [IMPACT, failed.promise, fresh.promise, new Promise(() => undefined)],
    },
    OPEN_DOCS,
  );

  let dialog = await openRestrict();
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: /Bruno Costa/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  dialog = await openRestrict();
  expect(within(dialog).getByRole("status", { name: "Loading who loses access" })).toBeVisible();
  failed.resolve({ status: 500, body: { type: "about:blank", title: "Internal", status: 500, code: "internal" } });
  expect(await within(dialog).findByText("Could not reach Agora.")).toBeVisible();
  fireEvent.click(footerClose());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  dialog = await openRestrict();
  expect(within(dialog).getByRole("status", { name: "Loading who loses access" })).toBeVisible();
  expect(within(dialog).queryByText("Could not reach Agora.")).toBeNull();
  fresh.resolve(IMPACT);
  expect(await within(dialog).findByRole("checkbox", { name: /Bruno Costa/ })).not.toBeChecked();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await openRestrict();
  fireEvent.click(footerClose());
  const last = api.requests.lastIndexOf(`GET ${IMPACT_URL}`);
  await waitFor(() => expect(api.signals[last]?.aborted).toBe(true));
});

// fails if: a click outside loses who was checked, or keeps open a dialog with nothing checked
it("a click outside closes the restriction only while nobody is checked", async () => {
  renderPage({ [GRANTS_URL]: { status: 200, body: { grants: [] } }, [IMPACT_URL]: IMPACT }, OPEN_DOCS);

  let dialog = await openRestrict();
  await within(dialog).findByRole("checkbox", { name: /Gabriela Melo/ });
  await clickOutside();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  dialog = await openRestrict();
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: /Gabriela Melo/ }));
  await clickOutside();
  expect(screen.getByRole("dialog", { name: "Restrict Product docs?" })).toBeVisible();
  // Cancel forgets the choice: opened again, a click outside closes it.
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  dialog = await openRestrict();
  await within(dialog).findByRole("checkbox", { name: /Gabriela Melo/ });
  await clickOutside();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// fails if: a restriction that failed or was refused for another reason reads the impact again or says the wrong thing
it.each([
  [
    { status: 500, body: { type: "about:blank", title: "Internal", status: 500, code: "internal" } },
    "Could not reach Agora.",
  ],
  [PROBLEM(403, "forbidden", "Ask an Owner of the workspace."), "Ask an Owner of the workspace."],
])("a restriction answered %j says %s and keeps the impact", async (reply, message) => {
  const { api } = renderPage(
    { [GRANTS_URL]: { status: 200, body: { grants: [] } }, [IMPACT_URL]: IMPACT, [AUDIENCE_URL]: reply },
    OPEN_DOCS,
  );

  const dialog = await openRestrict();
  await within(dialog).findByRole("checkbox", { name: /Bruno Costa/ });
  fireEvent.click(within(dialog).getByRole("button", { name: "Restrict" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(message);
  expect(api.requests.filter((request) => request === `GET ${IMPACT_URL}`)).toHaveLength(1);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const again = await openRestrict();
  await within(again).findByRole("checkbox", { name: /Bruno Costa/ });
  expect(within(again).queryByRole("alert")).toBeNull();
});

// fails if: opening says nothing while on its way, closes on a failure, or keeps an old error when asked again
it("opening shows it is on its way, keeps the dialog on a failure, and starts clean the next time", async () => {
  const pending = deferred();
  const refused = deferred();
  const restricted: CollectionResponse = { ...DOCS, audience: "restricted", maintainers: [] };
  renderPage(
    {
      [GRANTS_URL]: { status: 200, body: { grants: [] } },
      [AUDIENCE_URL]: [pending.promise, refused.promise],
    },
    restricted,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Open to everyone" }));
  let dialog = await screen.findByRole("alertdialog", { name: "Open Product docs to everyone?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Open to everyone" }));
  expect(await within(dialog).findByText("Opening to everyone…")).toBeVisible();
  pending.resolve({ status: 500, body: { type: "about:blank", title: "Internal", status: 500, code: "internal" } });
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Open to everyone" }));
  expect(await within(dialog).findByText("Opening to everyone…")).toBeVisible();
  expect(within(dialog).queryByRole("alert")).toBeNull();
  refused.resolve(PROBLEM(403, "forbidden", "Ask an Owner of the workspace."));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Ask an Owner of the workspace.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "Open to everyone" }));
  dialog = await screen.findByRole("alertdialog", { name: "Open Product docs to everyone?" });
  expect(within(dialog).queryByRole("alert")).toBeNull();
});

// fails if: a Collection from before audiences offers to change one it does not have
it("a Collection without an audience offers no change of audience", async () => {
  renderPage({ [GRANTS_URL]: { status: 200, body: { grants: [] } } });

  expect(await screen.findByRole("button", { name: "Give access" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Restrict access" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open to everyone" })).toBeNull();
});

// fails if: after moving to another Collection, its restriction reads the impact of the first one
it("another Collection reads its own impact", async () => {
  const next = { ...OPEN_DOCS, id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c4", name: "Next collection" };
  const api = fakeApiFetch({
    [`/api/collections/${DOCS.id}`]: { status: 200, body: OPEN_DOCS },
    [`/api/collections/${next.id}`]: { status: 200, body: next },
    [GRANTS_URL]: { status: 200, body: { grants: [] } },
    [`/api/collections/${next.id}/grants`]: { status: 200, body: { grants: [] } },
    [`/api/collections/${DOCS.id}/agents`]: { status: 200, body: { agents: [], otherAgents: 0 } },
    [`/api/collections/${DOCS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`/api/collections/${DOCS.id}/groups`]: NO_GROUPS,
    [`/api/collections/${next.id}/agents`]: { status: 200, body: { agents: [], otherAgents: 0 } },
    [`/api/collections/${next.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`/api/collections/${next.id}/groups`]: NO_GROUPS,
    [`/api/collections/${next.id}/audience-impact`]: IMPACT,
    "/api/library/data-sources": DATA_SOURCES,
    "/api/members": MEMBERS,
  });
  const props = {
    client: createApiClient({ fetch: api.fetch }),
    failureText: () => "Could not reach Agora.",
    onSignedOut: () => undefined,
    onBack: () => undefined,
    onEdit: () => undefined,
    onRemoved: () => undefined,
    onOpenRoom: () => undefined,
  };
  const view = render(<CollectionPage {...props} collectionId={DOCS.id} />);
  await screen.findByRole("button", { name: "Restrict access" });
  view.rerender(<CollectionPage {...props} collectionId={next.id} />);
  await screen.findByRole("heading", { name: "Next collection" });

  fireEvent.click(screen.getByRole("button", { name: "Restrict access" }));
  const dialog = await screen.findByRole("dialog", { name: "Restrict Next collection?" });
  expect(await within(dialog).findByRole("checkbox", { name: /Bruno Costa/ })).toBeVisible();
  expect(api.requests).not.toContain(`GET ${IMPACT_URL}`);
});

// fails if: the Collection's new tab is not connected to the authorized digest reader
it("opens weekly changes from the Collection without changing its access controls", async () => {
  const { api } = renderPage(
    { [`/api/memory-propagation/collections/${DOCS.id}/digests`]: { status: 200, body: { digests: [] } } },
    { ...DOCS, canManage: false },
  );
  const tab = await screen.findByRole("tab", { name: "What changed" });
  fireEvent.mouseDown(tab);
  fireEvent.mouseUp(tab);
  fireEvent.click(tab);
  expect(await screen.findByText("No weekly changes")).toBeVisible();
  expect(api.requests).toContain(`GET /api/memory-propagation/collections/${DOCS.id}/digests`);
  expect(screen.queryByRole("tab", { name: /Access/ })).not.toBeInTheDocument();
});
