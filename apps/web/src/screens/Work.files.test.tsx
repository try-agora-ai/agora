import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { writes } from "@/testing/requests.ts";
import { NO_ROOMS, renderApp, SIGNED_IN } from "../testing/render-app.tsx";

const ANA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a5d1", name: "Ana Lima" };
const NO_FILES = { status: 200, body: { files: [], connectedBy: null, connectedAt: null } };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const file = (name: string, overrides: Record<string, unknown>) => ({
  id: `file_0199e5c2-7f3a-7b4c-8d5e-6f708192a7${String(name.length).padStart(2, "0")}`,
  name,
  kind: name.split(".").at(-1),
  sizeBytes: 1_887_437,
  status: "indexed",
  textBytes: 40_000,
  failureCode: null,
  createdAt: "2026-10-22T09:00:00.000Z",
  uploadedBy: ANA,
  ...overrides,
});
type Reply = { status: number; body: unknown };

// fails if: Files drops another year from its connection metadata or an uploaded file's date
it.each(["/library/connections", "/library/connections/files"])(
  "Files includes another year in its dates at %s",
  async (path) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
    renderApp(
      {
        "/api/me": SIGNED_IN,
        "/api/rooms": NO_ROOMS,
        "/api/library/connections": { status: 200, body: { connections: [] } },
        "/api/library/files": {
          status: 200,
          body: {
            connectedBy: ANA,
            connectedAt: new Date(2025, 9, 3, 10).toISOString(),
            files: [file("sales-playbook.docx", { createdAt: new Date(2025, 9, 5, 10).toISOString() })],
          },
        },
      },
      path,
    );

    if (path === "/library/connections") {
      const row = await screen.findByRole("listitem", { name: "Files" });
      expect(within(row).getByText("Connected by Ana Lima on Oct 3, 2025")).toBeVisible();
    } else {
      expect(await screen.findByText("Connected by Ana Lima on Oct 3, 2025 · 1 file")).toBeVisible();
      const row = screen.getByRole("listitem", { name: "sales-playbook.docx" });
      expect(within(row).getByText("1.8 MB · Uploaded by Ana Lima on Oct 5, 2025")).toBeVisible();
    }
  },
);

/** A file of `size` bytes, without holding them: only its size and name are read before it is sent. */
function fileOf(name: string, size: number): File {
  const file = new File(["x"], name);
  Object.defineProperty(file, "size", { value: size });
  return file;
}

// fails if: a file over 50 MB or of a type the Library does not take reaches the API, or is refused without a word
it("a file over 50 MB and an image are refused on the screen, naming each, and nothing is sent", async () => {
  const { api } = renderApp(
    { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/library/files": NO_FILES },
    "/library/connections/files",
  );

  const input = await screen.findByLabelText("Choose files to upload");
  fireEvent.change(input, {
    target: {
      files: [fileOf("market-study-2026.pdf", 64 * 1024 * 1024), fileOf("team-photo.png", 3 * 1024 * 1024)],
    },
  });

  const notices = await screen.findAllByRole("alert");
  expect(notices.map((notice) => notice.textContent)).toEqual([
    "market-study-2026.pdf is 64 MB, so it wasn't uploaded. Files can be up to 50 MB.",
    "team-photo.png wasn't uploaded: images aren't supported. Upload PDF, DOCX, PPTX, TXT, MD or CSV files.",
  ]);
  expect(writes(api.requests)).toEqual([]);
  expect(
    within(screen.getByRole("main")).getByText(
      "No files yet. What you upload is indexed for the Collections that include Files.",
    ),
  ).toBeVisible();
});

// fails if: two refusals with the same words share a key, so one of them may not show (#485)
it("two files refused with the same words are both refused on the screen", async () => {
  const keys = vi.spyOn(console, "error");
  renderApp(
    { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/library/files": NO_FILES },
    "/library/connections/files",
  );
  const input = await screen.findByLabelText("Choose files to upload");
  const photo =
    "team-photo.png wasn't uploaded: images aren't supported. Upload PDF, DOCX, PPTX, TXT, MD or CSV files.";

  fireEvent.change(input, { target: { files: [fileOf("team-photo.png", 1024), fileOf("team-photo.png", 2048)] } });
  expect((await screen.findAllByRole("alert")).map((notice) => notice.textContent)).toEqual([photo, photo]);
  fireEvent.change(input, {
    target: { files: [fileOf("logo.png", 1024), fileOf("team-photo.png", 1024), fileOf("team-photo.png", 2048)] },
  });

  expect(screen.getAllByRole("alert").map((notice) => notice.textContent)).toEqual([
    "logo.png wasn't uploaded: images aren't supported. Upload PDF, DOCX, PPTX, TXT, MD or CSV files.",
    photo,
    photo,
  ]);
  expect(keys.mock.calls.filter(([message]) => String(message).includes("same key"))).toEqual([]);
});

// fails if: an upload is not shown while it is sent, or the file it became is not followed until it is indexed
it("an upload shows Uploading, then the file waits to be indexed and is read again until it is", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-10-22T12:00:00.000Z"));
  let answer: (reply: Reply) => void = () => undefined;
  const queued = file("pricing-2026.csv", {
    status: "queued",
    sizeBytes: 225_280,
    textBytes: null,
    createdAt: "2026-10-22T12:00:00.000Z",
  });
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/files": [
        NO_FILES,
        {
          status: 200,
          body: {
            connectedBy: ANA,
            connectedAt: "2026-10-03T12:00:00.000Z",
            files: [{ ...queued, status: "indexed", textBytes: 9_000 }],
          },
        },
      ],
      "POST /api/library/files": new Promise<Reply>((resolve) => {
        answer = resolve;
      }),
    },
    "/library/connections/files",
  );

  fireEvent.change(await screen.findByLabelText("Choose files to upload"), {
    target: { files: [fileOf("pricing-2026.csv", 225_280)] },
  });
  const sending = await screen.findByRole("listitem", { name: "pricing-2026.csv" });
  expect(sending).toHaveTextContent("Uploading");
  expect(sending).toHaveTextContent("Sending 220 KB…");
  answer({ status: 202, body: queued });

  await waitFor(() => expect(screen.getByRole("listitem", { name: "pricing-2026.csv" })).toHaveTextContent("Queued"));
  expect(screen.getByRole("listitem", { name: "pricing-2026.csv" })).toHaveTextContent(
    "220 KB · Uploaded by Ana Lima just nowQueuedWaiting to be indexed",
  );
  expect(screen.getByText("Connected by Ana Lima on Oct 22 · 1 file")).toBeVisible();
  await vi.advanceTimersByTimeAsync(5_000);
  await waitFor(() =>
    expect(screen.getByRole("listitem", { name: "pricing-2026.csv" })).toHaveTextContent("IndexedSearchable"),
  );
  expect(api.requests.filter((request) => request === "POST /api/library/files")).toHaveLength(1);
});

// fails if: a refusal of the API is lost, a file cut or failed does not say why, or Files does not say who sent each
// file and who connected it (#298)
it("the API's refusal names the file, and each file says how its text stands", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-22T12:00:00.000Z"));
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/files": {
        status: 200,
        body: {
          connectedBy: ANA,
          connectedAt: "2026-10-03T12:00:00.000Z",
          files: [
            file("sales-playbook.docx", {}),
            file("support-tickets-2025.txt", {
              status: "truncated",
              sizeBytes: 10_066_330,
              textBytes: 2 * 1024 * 1024,
              createdAt: "2026-10-21T09:00:00.000Z",
            }),
            file("signed-contract-scan.pdf", {
              status: "failed",
              textBytes: null,
              failureCode: "no_extractable_text",
              createdAt: "2026-10-21T09:00:00.000Z",
            }),
          ],
        },
      },
      "POST /api/library/files": {
        status: 415,
        body: {
          type: "about:blank",
          title: "The Library does not take this type of file yet",
          status: 415,
          code: "file_type_not_supported",
        },
      },
    },
    "/library/connections/files",
  );

  const rows = await screen.findByRole("list", { name: "Files" });
  expect(
    within(rows)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    "sales-playbook.docx1.8 MB · Uploaded by Ana Lima todayIndexedSearchable",
    "support-tickets-2025.txt9.6 MB · Uploaded by Ana Lima yesterdayIndexed · cutOver the text limit: only the first 2 MB of text is searchable.",
    "signed-contract-scan.pdf1.8 MB · Uploaded by Ana Lima yesterdayFailedNo text found. Scanned PDFs aren't supported.",
  ]);
  // #298: who connected Files, with the first file, and how many it holds.
  expect(screen.getByText("Connected by Ana Lima on Oct 3 · 3 files")).toBeVisible();

  fireEvent.change(screen.getByLabelText("Choose files to upload"), {
    target: { files: [fileOf("notes.txt", 2_000)] },
  });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "notes.txt wasn't uploaded: its type or its text isn't supported. Upload PDF, DOCX, PPTX, TXT, MD or CSV files.",
  );
});

// fails if: a file left out of the search at the plan's limit reads as a failure to upload again, or an upload past
// the storage limit is not said with what frees it (ADR-0159, #1350)
it("a file past the plan's limit says it is not searchable, and an upload past it says how to free room", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-22T12:00:00.000Z"));
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/files": {
        status: 200,
        body: {
          connectedBy: ANA,
          connectedAt: "2026-10-03T12:00:00.000Z",
          files: [file("roadmap.md", { status: "failed", textBytes: null, failureCode: "storage_limit_reached" })],
        },
      },
      "POST /api/library/files": {
        status: 402,
        body: { type: "about:blank", title: "Storage limit reached", status: 402, code: "storage_limit_reached" },
      },
    },
    "/library/connections/files",
  );

  const rows = await screen.findByRole("list", { name: "Files" });
  expect(within(rows).getByRole("listitem")).toHaveTextContent(
    "FailedNot searchable: this workspace reached its plan's limit of indexed knowledge.",
  );

  fireEvent.change(screen.getByLabelText("Choose files to upload"), {
    target: { files: [fileOf("notes.md", 2_000)] },
  });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "notes.md wasn't uploaded: this workspace reached its plan's storage limit. Remove files or upgrade the plan.",
  );
});

// fails if: holding files over the page does not say it, or dropped files skip the checks
it("files held over the page turn the zone into Drop, and dropped files are checked as picked ones", async () => {
  const { api } = renderApp(
    { "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, "/api/library/files": NO_FILES },
    "/library/connections/files",
  );

  const zone = await screen.findByRole("region", { name: "Drop zone" });
  const held = { types: ["Files"], items: [{}, {}, {}], files: [] };
  fireEvent.dragEnter(zone, { dataTransfer: held });
  expect(await screen.findByText("Drop to upload 3 files")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Upload files" })).toBeNull();

  fireEvent.drop(zone, { dataTransfer: { ...held, files: [fileOf("archive.zip", 1_000)] } });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "archive.zip wasn't uploaded: its type isn't supported. Upload PDF, DOCX, PPTX, TXT, MD or CSV files.",
  );
  expect(screen.getByText("Drag files here, or upload them")).toBeVisible();
  expect(writes(api.requests)).toEqual([]);
});

// fails if: a list asked before an upload, answered after it, takes away the uploaded file or stops reading the list
it("a list asked before an upload does not hide the uploaded file, and the list is still read while it is queued", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-10-22T12:00:00.000Z"));
  let first: (reply: Reply) => void = () => undefined;
  const queued = file("notes.txt", {
    status: "queued",
    sizeBytes: 5,
    textBytes: null,
    createdAt: "2026-10-22T12:00:00.000Z",
  });
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/files": [
        new Promise<Reply>((resolve) => {
          first = resolve;
        }),
        {
          status: 200,
          body: {
            connectedBy: ANA,
            connectedAt: "2026-10-03T12:00:00.000Z",
            files: [{ ...queued, status: "indexed", textBytes: 5 }],
          },
        },
      ],
      "POST /api/library/files": { status: 202, body: queued },
    },
    "/library/connections/files",
  );

  fireEvent.change(await screen.findByLabelText("Choose files to upload"), {
    target: { files: [fileOf("notes.txt", 5)] },
  });
  await waitFor(() => expect(screen.getByRole("listitem", { name: "notes.txt" })).toHaveTextContent("Queued"));
  await act(async () => {
    first(NO_FILES);
  });
  expect(screen.getByRole("listitem", { name: "notes.txt" })).toHaveTextContent("Queued");

  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  await waitFor(() =>
    expect(screen.getByRole("listitem", { name: "notes.txt" })).toHaveTextContent("IndexedSearchable"),
  );
  expect(api.requests.filter((request) => request === "GET /api/library/files")).toHaveLength(2);
});

// fails if: an upload does not show how much of the file went out, in percent of its size, as it goes (#298)
it("an upload shows the percentage of the file sent as it goes, and who sends it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-22T12:00:00.000Z"));
  let answer: (reply: Reply) => void = () => undefined;
  const size = 18 * 1024 * 1024;
  const deck = file("q3-board-deck.pptx", {
    status: "queued",
    sizeBytes: size,
    textBytes: null,
    createdAt: "2026-10-22T12:00:00.000Z",
  });
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/files": NO_FILES,
      "POST /api/library/files": new Promise<Reply>((resolve) => {
        answer = resolve;
      }),
    },
    "/library/connections/files",
  );

  fireEvent.change(await screen.findByLabelText("Choose files to upload"), {
    target: { files: [fileOf("q3-board-deck.pptx", size)] },
  });
  const sending = await screen.findByRole("listitem", { name: "q3-board-deck.pptx" });
  await waitFor(() => expect(api.uploads).toHaveLength(1));
  act(() => api.uploads[0]?.(7_927_235, size));

  expect(sending).toHaveTextContent("18 MB · Uploaded by Ada Lovelace just nowUploading42% of 18 MB");
  expect(within(sending).getByRole("progressbar", { name: "Uploading q3-board-deck.pptx" })).toHaveAttribute(
    "aria-valuenow",
    "42",
  );
  await act(async () => answer({ status: 202, body: deck }));
  await waitFor(() => expect(screen.getByRole("listitem", { name: "q3-board-deck.pptx" })).toHaveTextContent("Queued"));
});

// fails if: the row of Files in Connections does not say who connected it with the first file, and when (#298)
it("the row of Files says who connected it, with the first file", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/connections": { status: 200, body: { connections: [] } },
      "/api/library/files": {
        status: 200,
        body: { connectedBy: ANA, connectedAt: "2026-10-03T12:00:00.000Z", files: [file("sales-playbook.docx", {})] },
      },
    },
    "/library/connections",
  );

  const row = await screen.findByRole("listitem", { name: "Files" });
  expect(within(row).getByText("Connected by Ana Lima on Oct 3")).toBeVisible();
});

// fails if: a file is removed without asking first, stays listed once removed, or a file a Room uses is refused
// without saying how many Rooms and Collections use it (#316)
it("Remove asks first; a file Rooms use is not removed and the dialog says how many, and one they do not leaves the list", async () => {
  const plan = file("plan-2026.md", {});
  const notes = file("notes.md", {});
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/files": {
        status: 200,
        body: { connectedBy: ANA, connectedAt: "2026-10-03T12:00:00.000Z", files: [plan, notes] },
      },
      [`DELETE /api/library/files/${plan.id}`]: {
        status: 409,
        body: {
          type: "about:blank",
          title: "Rooms use this content",
          status: 409,
          code: "source_in_use",
          roomCount: 3,
          collectionCount: 2,
        },
      },
      [`DELETE /api/library/files/${notes.id}`]: { status: 204, body: null },
    },
    "/library/connections/files",
  );

  const row = await screen.findByRole("listitem", { name: "plan-2026.md" });
  fireEvent.click(within(row).getByRole("button", { name: "Remove plan-2026.md" }));
  const asked = await screen.findByRole("alertdialog", { name: "Remove plan-2026.md?" });
  expect(asked).toHaveTextContent(
    "Agents stop finding it, and their citations of it show it as deleted. This can't be undone.",
  );
  expect(writes(api.requests)).toEqual([]);
  fireEvent.click(within(asked).getByRole("button", { name: "Remove" }));
  expect(await within(asked).findByRole("alert")).toHaveTextContent(
    "plan-2026.md feeds 2 Collections used in 3 Rooms, so it wasn't removed. Take those Collections out of the Rooms first, then try again.",
  );
  // Cancel turned into Close, beside the X.
  const [close] = within(asked).getAllByRole("button", { name: "Close" });
  if (close) fireEvent.click(close);
  expect(screen.getByRole("listitem", { name: "plan-2026.md" })).toBeVisible();

  fireEvent.click(
    within(screen.getByRole("listitem", { name: "notes.md" })).getByRole("button", { name: "Remove notes.md" }),
  );
  const confirm = await screen.findByRole("alertdialog", { name: "Remove notes.md?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));

  await waitFor(() => expect(screen.queryByRole("listitem", { name: "notes.md" })).toBeNull());
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(writes(api.requests)).toEqual([
    `DELETE /api/library/files/${plan.id}`,
    `DELETE /api/library/files/${notes.id}`,
  ]);
});

// fails if: a file sent while the Library is down shows a generic error, or Try again does not send it again (#652)
it("a file sent while the Library is down says so with Try again, which sends that file again", async () => {
  const queued = file("notes.txt", { status: "queued", sizeBytes: 5, textBytes: null });
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/library/files": NO_FILES,
      "POST /api/library/files": [
        {
          status: 503,
          body: {
            type: "about:blank",
            title: "Library unavailable",
            status: 503,
            code: "library_unavailable",
            detail: "The Library is unavailable right now. Try again in a moment.",
          },
        },
        { status: 202, body: queued },
      ],
    },
    "/library/connections/files",
  );

  fireEvent.change(await screen.findByLabelText("Choose files to upload"), {
    target: { files: [fileOf("notes.txt", 5)] },
  });
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("notes.txt wasn't uploaded: the Library is unavailable right now.");
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));

  await waitFor(() => expect(screen.getByRole("listitem", { name: "notes.txt" })).toHaveTextContent("Queued"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.requests.filter((request) => request === "POST /api/library/files")).toHaveLength(2);
});
