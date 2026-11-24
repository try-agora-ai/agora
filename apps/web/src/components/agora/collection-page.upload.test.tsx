import type { CollectionResponse, LibraryFileResponse } from "@agora/contracts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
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

const refusal = (status: number, code: string) => ({
  status,
  body: { type: "about:blank", title: "Refused", status, code },
});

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
  // The names of the files each upload's form carried: the fake API reads no form.
  const sent: string[] = [];
  const fetch: typeof api.fetch = (input, init) => {
    const file = init?.body instanceof FormData ? init.body.get("file") : null;
    if (file instanceof File) sent.push(file.name);
    return api.fetch(input, init);
  };
  render(
    <CollectionPage
      client={createApiClient({ fetch })}
      collectionId={collection.id}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => went.push("signed out")}
      onBack={() => undefined}
      onEdit={() => undefined}
      onRemoved={() => undefined}
      onOpenRoom={() => undefined}
    />,
  );
  return { api, went, sent };
}

async function openContent() {
  await screen.findByRole("heading", { name: "People" });
  fireEvent.mouseDown(screen.getByRole("tab", { name: /Content/ }), { button: 0 });
  return screen.findByRole("tabpanel", { name: /Content/ });
}

const pick = (content: HTMLElement, files: File[] | null) =>
  fireEvent.change(within(content).getByLabelText("Choose files to upload"), { target: { files } });

// fails if: a maintainer has no way to send a file, or the file sent does not show in the Collection's content
it("a maintainer uploads a file in Content, and the Collection lists it", async () => {
  const { api, sent } = renderPage({
    [PATH]: [
      { status: 200, body: PEOPLE },
      { status: 200, body: WITH_FILE },
    ],
    [`POST ${PATH}/files`]: { status: 202, body: SENT },
  });
  const content = await openContent();
  expect(screen.queryAllByRole("alert")).toEqual([]);
  expect(content).toHaveTextContent(
    "Upload files for this Collection: PDF, DOCX, PPTX, TXT, MD or CSV, up to 50 MB each. Owners add content from Connections.",
  );

  pick(content, [fileOf("handbook.md")]);

  await waitFor(() => expect(within(content).getByRole("list", { name: "Content" })).toHaveTextContent("handbook.md"));
  expect(writes(api.requests)).toEqual([`POST ${PATH}/files`]);
  expect(sent).toEqual(["handbook.md"]);
  expect(screen.getByRole("tab", { name: "Content · 1" })).toBeInTheDocument();
  expect(screen.queryAllByRole("alert")).toEqual([]);
});

// fails if: a reader is offered to send files they would be refused
it("a reader sees the content without any way to upload", async () => {
  renderPage({}, { ...PEOPLE, canManage: false, maintainers: [] });

  const content = await openContent();

  expect(within(content).queryByRole("button", { name: "Upload files" })).toBeNull();
  expect(within(content).queryByLabelText("Choose files to upload")).toBeNull();
});

// fails if: "Upload files" does not open the picker, or the picker is reachable by Tab besides the button
it("Upload files opens the file picker, which stays out of the Tab order", async () => {
  renderPage({});
  const content = await openContent();
  const input = within(content).getByLabelText<HTMLInputElement>("Choose files to upload");
  const opened = vi.spyOn(input, "click").mockImplementation(() => undefined);

  fireEvent.click(within(content).getByRole("button", { name: "Upload files" }));

  expect(opened).toHaveBeenCalledTimes(1);
  expect(input.tabIndex).toBe(-1);
});

// fails if: the picker keeps the file picked, so picking the same file again does not send it again
it("the picker is cleared after each pick, so the same file can be picked again", async () => {
  renderPage({ [`POST ${PATH}/files`]: { status: 202, body: SENT } });
  const content = await openContent();
  const input = within(content).getByLabelText<HTMLInputElement>("Choose files to upload");
  const cleared = vi.spyOn(input, "value", "set").mockImplementation(() => undefined);

  pick(content, [fileOf("handbook.md")]);

  expect(cleared.mock.calls).toEqual([[""]]);
});

// fails if: a change without files sends anything or tells a refusal
it("a pick without files sends nothing and tells nothing", async () => {
  const { api } = renderPage({});
  const content = await openContent();

  pick(content, null);

  expect(screen.queryAllByRole("alert")).toEqual([]);
  expect(writes(api.requests)).toEqual([]);
});

// fails if: the file being sent is not shown, or a second pick can start while it travels
it("while a file travels the page says so and Upload files waits", async () => {
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  renderPage({
    [PATH]: [
      { status: 200, body: PEOPLE },
      { status: 200, body: WITH_FILE },
    ],
    [`POST ${PATH}/files`]: answer.promise,
  });
  const content = await openContent();

  pick(content, [fileOf("handbook.md")]);

  expect(await within(content).findByRole("status")).toHaveTextContent("Uploading handbook.md…");
  expect(within(content).getByRole("button", { name: "Upload files" })).toBeDisabled();
  answer.resolve({ status: 202, body: SENT });
  await waitFor(() => expect(within(content).queryByRole("status")).toBeNull());
  expect(within(content).getByRole("button", { name: "Upload files" })).toBeEnabled();
});

// fails if: a file the Library does not take is sent, or a refusal of the API is not told
it("a file of a type the Library does not take is not sent, and a refusal of the API is told", async () => {
  const { api } = renderPage({ [`POST ${PATH}/files`]: refusal(403, "forbidden") });
  const content = await openContent();

  pick(content, [fileOf("photo.png")]);
  expect((await screen.findAllByRole("alert")).map((alert) => alert.textContent)).toEqual([
    "photo.png wasn't uploaded: images aren't supported. Upload PDF, DOCX, PPTX, TXT, MD or CSV files.",
  ]);
  expect(writes(api.requests)).toEqual([]);

  pick(content, [fileOf("notes.md")]);
  expect(await screen.findByText("notes.md wasn't uploaded: you no longer maintain this Collection.")).toBeVisible();
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(writes(api.requests)).toEqual([`POST ${PATH}/files`]);
});

// fails if: a refusal of the API is told with other words than its code says
it.each([
  {
    status: 413,
    code: "payload_too_large",
    text: "notes.md is 1 KB, so it wasn't uploaded. Files can be up to 50 MB.",
  },
  {
    status: 415,
    code: "file_type_not_supported",
    text: "notes.md wasn't uploaded: its type or its text isn't supported. Upload PDF, DOCX, PPTX, TXT, MD or CSV files.",
  },
  { status: 404, code: "not_found", text: "notes.md wasn't uploaded: this Collection is no longer available to you." },
  // ADR-0159 (#1350): past the plan's storage limit.
  {
    status: 402,
    code: "storage_limit_reached",
    text: "notes.md wasn't uploaded: this workspace reached its plan's storage limit. Remove files or upgrade the plan.",
  },
  {
    status: 503,
    code: "library_unavailable",
    text: "notes.md wasn't uploaded: the Library didn't answer. Try again in a few minutes.",
  },
])("a $status refusal is told by its code", async ({ status, code, text }) => {
  renderPage({ [`POST ${PATH}/files`]: refusal(status, code) });
  const content = await openContent();

  pick(content, [fileOf("notes.md")]);

  expect((await screen.findAllByRole("alert")).map((alert) => alert.textContent)).toEqual([text]);
});

// fails if: two files refused by the API tell only the last refusal
it("each file the API refuses keeps its own notice", async () => {
  renderPage({ [`POST ${PATH}/files`]: [refusal(403, "forbidden"), refusal(403, "forbidden")] });
  const content = await openContent();

  pick(content, [fileOf("a.md"), fileOf("b.md")]);

  await waitFor(() =>
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
      "a.md wasn't uploaded: you no longer maintain this Collection.",
      "b.md wasn't uploaded: you no longer maintain this Collection.",
    ]),
  );
});

// fails if: the API out of reach is not told, or an ended session keeps sending
it("the API out of reach is told; an ended session signs out and stops sending", async () => {
  const unreachable = renderPage({ [`POST ${PATH}/files`]: new TypeError("Failed to fetch") });
  const content = await openContent();
  pick(content, [fileOf("notes.md")]);
  expect((await screen.findAllByRole("alert")).map((alert) => alert.textContent)).toEqual([
    "notes.md wasn't uploaded: Could not reach Agora.",
  ]);
  expect(unreachable.went).toEqual([]);
  cleanup();

  const ended = renderPage({ [`POST ${PATH}/files`]: refusal(401, "unauthenticated") });
  pick(await openContent(), [fileOf("a.md"), fileOf("b.md")]);
  await waitFor(() => expect(ended.went).toEqual(["signed out"]));
  expect(writes(ended.api.requests)).toEqual([`POST ${PATH}/files`]);
  expect(screen.queryAllByRole("alert")).toEqual([]);
});
