import type { CollectionResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { writes } from "@/testing/requests.ts";
import { CollectionPage } from "./collection-page.tsx";

// #955: the files of a Collection's own folder read as "Collection files", and its Owners and maintainers remove them
// from Content; the content of Connections is not removed there.

const FOLDER = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a3";
const DRIVE = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a4";
const FILE_ID = "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a4f1";
const FILE = {
  dataSourceId: FOLDER,
  nodeId: FILE_ID,
  title: "handbook.md",
  nodeKind: "file",
  inCollectionFolder: true,
};
const SPEC = {
  dataSourceId: DRIVE,
  nodeId: "doc-spec",
  title: "Spec",
  nodeKind: "document",
  inCollectionFolder: false,
};

const PEOPLE: CollectionResponse = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1",
  name: "People",
  audience: "restricted",
  description: "",
  items: [FILE],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: true,
  canManageContent: false,
  maintainers: [],
};
const PATH = `/api/collections/${PEOPLE.id}`;

function renderPage(routes: Parameters<typeof fakeApiFetch>[0], collection = PEOPLE) {
  const api = fakeApiFetch({
    [PATH]: { status: 200, body: collection },
    [`${PATH}/agents`]: { status: 200, body: { agents: [], otherAgents: 0 } },
    [`${PATH}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`${PATH}/people`]: { status: 200, body: { people: [] } },
    [`${PATH}/grants`]: { status: 200, body: { grants: [] } },
    ...routes,
  });
  const went: string[] = [];
  render(
    <CollectionPage
      client={createApiClient({ fetch: api.fetch })}
      collectionId={collection.id}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => went.push("signed out")}
      onBack={() => undefined}
      onEdit={() => undefined}
      onRemoved={() => undefined}
      onOpenRoom={() => undefined}
    />,
  );
  return { api, went };
}

async function openContent() {
  await screen.findByRole("heading", { name: "People" });
  fireEvent.mouseDown(screen.getByRole("tab", { name: /Content/ }), { button: 0 });
  return screen.findByRole("tabpanel", { name: /Content/ });
}

// fails if: a Collection with only files of its folder says nothing of where they come from, or calls them Files
it("a Collection with only files of its folder comes from Collection files", async () => {
  renderPage({});

  const content = await openContent();

  expect(screen.getByText("From Collection files · 1 file")).toBeInTheDocument();
  expect(within(content).getByRole("listitem", { name: "handbook.md" })).toHaveTextContent("Collection files · File");
});

// fails if: a maintainer cannot remove a file of the folder, the removal is not asked first, or the list keeps it
it("a maintainer removes a file of the folder after confirming, and the Collection no longer lists it", async () => {
  const { api, went } = renderPage({
    [PATH]: [
      { status: 200, body: PEOPLE },
      { status: 200, body: { ...PEOPLE, items: [] } },
    ],
    [`DELETE ${PATH}/files/${FILE_ID}`]: { status: 204, body: null },
  });
  const content = await openContent();

  fireEvent.click(within(content).getByRole("button", { name: "Remove handbook.md" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Remove handbook.md?" });
  expect(writes(api.requests)).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  // The page is read again, and the file is no longer among its content.
  await waitFor(() =>
    expect(within(content).queryByRole("listitem", { name: "handbook.md", hidden: true })).toBeNull(),
  );
  expect(writes(api.requests)).toEqual([`DELETE ${PATH}/files/${FILE_ID}`]);
  expect(api.requests.filter((request) => request === `GET ${PATH}`)).toHaveLength(2);
  expect(went).toEqual([]);
});

// fails if: a refusal closes the dialog as if the file were removed, or says nothing of why
it("a removal refused keeps the file and says why in the dialog", async () => {
  const { api, went } = renderPage({
    [`DELETE ${PATH}/files/${FILE_ID}`]: {
      status: 403,
      body: {
        type: "about:blank",
        title: "You cannot manage this Collection",
        status: 403,
        code: "forbidden",
        detail: "Ask an Owner of the workspace.",
      },
    },
  });
  const content = await openContent();

  fireEvent.click(within(content).getByRole("button", { name: "Remove handbook.md" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Remove handbook.md?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));

  await waitFor(() => expect(dialog).toHaveTextContent("Ask an Owner of the workspace."));
  // The open dialog hides the page from the accessibility tree; the file is still listed under it.
  expect(within(content).getByRole("listitem", { name: "handbook.md", hidden: true })).toBeInTheDocument();
  // Nothing changed: the Collection is not read again, and the person stays signed in.
  expect(api.requests.filter((request) => request === `GET ${PATH}`)).toHaveLength(1);
  expect(went).toEqual([]);
});

// fails if: the session ended during the removal and the page stays as if nothing happened
it("a removal answered with the session ended signs the person out", async () => {
  const { went } = renderPage({
    [`DELETE ${PATH}/files/${FILE_ID}`]: {
      status: 401,
      body: { type: "about:blank", title: "Unauthenticated", status: 401, code: "unauthenticated" },
    },
  });
  const content = await openContent();

  fireEvent.click(within(content).getByRole("button", { name: "Remove handbook.md" }));
  fireEvent.click(
    within(await screen.findByRole("alertdialog", { name: "Remove handbook.md?" })).getByRole("button", {
      name: "Remove",
    }),
  );

  await waitFor(() => expect(went).toEqual(["signed out"]));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

// fails if: a reader is offered to remove, or content of a Connection is removable from the page
it("only files of the folder are removable, and only by who maintains the Collection", async () => {
  renderPage({}, { ...PEOPLE, items: [FILE, SPEC], canManage: false });

  const content = await openContent();

  expect(within(content).getByRole("listitem", { name: "Spec" })).toBeInTheDocument();
  expect(within(content).queryByRole("button", { name: /^Remove / })).toBeNull();
});

// fails if: a maintainer is offered to remove content of a Connection, which only the editor of an Owner changes
it("a maintainer removes files of the folder but not the content of Connections", async () => {
  renderPage({}, { ...PEOPLE, items: [FILE, SPEC] });

  const content = await openContent();

  expect(within(content).getByRole("button", { name: "Remove handbook.md" })).toBeInTheDocument();
  expect(within(content).queryByRole("button", { name: "Remove Spec" })).toBeNull();
});
