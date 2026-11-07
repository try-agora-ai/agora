import type { CollectionResponse, LibraryFileResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { writes } from "@/testing/requests.ts";
import { CollectionPage } from "./collection-page.tsx";

// #911: whoever maintains a Collection sends files straight to it, in Content; the content of Connections stays with
// the Owners, and a reader sees no way to send.

const FILES = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a3";
const BRUNO = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a4b1", name: "Bruno Costa" };
const FILE_ID = "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a4f1";

const PEOPLE: CollectionResponse = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1",
  name: "People",
  audience: "restricted",
  description: "",
  items: [],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: true,
  canManageContent: false,
  maintainers: [BRUNO],
};
const PATH = `/api/collections/${PEOPLE.id}`;
const SENT: LibraryFileResponse = {
  id: FILE_ID,
  name: "handbook.md",
  kind: "md",
  sizeBytes: 10,
  status: "queued",
  textBytes: null,
  failureCode: null,
  createdAt: "2026-11-07T10:00:00.000Z",
  uploadedBy: BRUNO,
};
const WITH_FILE = {
  ...PEOPLE,
  items: [{ dataSourceId: FILES, nodeId: FILE_ID, title: "handbook.md", nodeKind: "file" }],
};

const fileOf = (name: string, size = 10) => new File(["x".repeat(size)], name);

function renderPage(routes: Parameters<typeof fakeApiFetch>[0], collection = PEOPLE) {
  const api = fakeApiFetch({
    [PATH]: { status: 200, body: collection },
    [`${PATH}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
    [`${PATH}/people`]: { status: 200, body: { people: [] } },
    [`${PATH}/grants`]: { status: 200, body: { grants: [] } },
    ...routes,
  });
  render(
    <CollectionPage
      client={createApiClient({ fetch: api.fetch })}
      collectionId={collection.id}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onBack={() => undefined}
      onEdit={() => undefined}
      onRemoved={() => undefined}
      onOpenRoom={() => undefined}
    />,
  );
  return api;
}

async function openContent() {
  await screen.findByRole("heading", { name: "People" });
  fireEvent.mouseDown(screen.getByRole("tab", { name: /Content/ }), { button: 0 });
  return screen.findByRole("tabpanel", { name: /Content/ });
}

// fails if: a maintainer has no way to send a file, or the file sent does not show in the Collection's content
it("a maintainer uploads a file in Content, and the Collection lists it", async () => {
  const api = renderPage({
    [PATH]: [
      { status: 200, body: PEOPLE },
      { status: 200, body: WITH_FILE },
    ],
    [`POST ${PATH}/files`]: { status: 202, body: SENT },
  });
  const content = await openContent();

  fireEvent.change(within(content).getByLabelText("Choose files to upload"), {
    target: { files: [fileOf("handbook.md")] },
  });

  await waitFor(() => expect(within(content).getByRole("list", { name: "Content" })).toHaveTextContent("handbook.md"));
  expect(writes(api.requests)).toEqual([`POST ${PATH}/files`]);
  expect(screen.getByRole("tab", { name: "Content · 1" })).toBeInTheDocument();
});

// fails if: a reader is offered to send files they would be refused
it("a reader sees the content without any way to upload", async () => {
  renderPage({}, { ...PEOPLE, canManage: false, maintainers: [] });

  const content = await openContent();

  expect(within(content).queryByRole("button", { name: "Upload files" })).toBeNull();
  expect(within(content).queryByLabelText("Choose files to upload")).toBeNull();
});

// fails if: a file the Library does not take is sent, or a refusal of the API is not told
it("a file of a type the Library does not take is not sent, and a refusal of the API is told", async () => {
  const api = renderPage({
    [`POST ${PATH}/files`]: {
      status: 403,
      body: { type: "about:blank", title: "You cannot manage this Collection", status: 403, code: "forbidden" },
    },
  });
  const content = await openContent();
  const input = within(content).getByLabelText("Choose files to upload");

  fireEvent.change(input, { target: { files: [fileOf("photo.png")] } });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "photo.png wasn't uploaded: images aren't supported. Upload PDF, DOCX, PPTX, TXT, MD or CSV files.",
  );
  expect(writes(api.requests)).toEqual([]);

  fireEvent.change(input, { target: { files: [fileOf("notes.md")] } });
  expect(await screen.findByText("notes.md wasn't uploaded: you no longer maintain this Collection.")).toBeVisible();
  expect(writes(api.requests)).toEqual([`POST ${PATH}/files`]);
});
