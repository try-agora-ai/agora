import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createCollection } from "../library/index.ts";
import { readStorageUsage, takeStorageSnapshots } from "./index.ts";

// #1319: a daily snapshot of what each workspace keeps (files, attachments, indexed text and chunks), taken by asking
// the Connectors and the Core, and read with the sums of each Collection.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const bob = { subject: "google-bob", email: "bob@other.test", name: "Bob" };

type TestDeps = ReturnType<typeof makeTestDeps>;

const at = (iso: string) => ({ now: () => new Date(iso) });

/** A workspace with a Notion data source of two documents, a data source of files, and an attachment. */
async function workspaceWithContent(deps: TestDeps, person = ada) {
  const { auth } = await ownerOfNewWorkspace(deps, person);
  const notion = deps.libraryIndex.addDataSource(auth.workspaceId, { name: "Handbook", kind: "notion" });
  deps.libraryIndex.addNode(notion, { id: "page-1", title: "Secret plan", kind: "notion_page" });
  deps.libraryIndex.addDocument(notion, { documentId: "page-1", title: "Secret plan", text: "abcde" });
  deps.libraryIndex.addDocument(notion, { documentId: "page-2", title: "Other", text: "αβ" });
  const files = deps.libraryIndex.addDataSource(auth.workspaceId, { name: "Files", kind: "upload" });
  await deps.librarySources.storeFile({
    workspaceId: auth.workspaceId,
    connectionId: files,
    dataSourceId: files,
    name: "Salaries.md",
    kind: "md",
    content: new TextEncoder().encode("0123456789"),
    uploadedBy: auth.userId,
  });
  deps.libraryIndex.addDocument(files, { documentId: "file-1", title: "Salaries.md", text: "0123456789" });
  deps.librarySources.addAttachment(auth.workspaceId, 7);
  return { auth, notion, files };
}

async function usageOf(deps: TestDeps, auth: AuthContext) {
  const read = await readStorageUsage(deps, auth);
  if (!read.ok) throw new Error(`Storage usage refused: ${read.error.code}`);
  if (read.value === null) throw new Error("No storage snapshot yet");
  return read.value;
}

// fails if: the snapshot does not match the sums the services hold, or a Collection's sums are wrong
it("the snapshot holds the services' sums, in all and by Collection", async () => {
  const deps = makeTestDeps({ clock: at("2026-11-24T03:00:00.000Z") });
  const { auth, notion } = await workspaceWithContent(deps);
  const whole = await createCollection(deps, auth, { name: "Handbook", items: [{ dataSourceId: notion }] });
  const part = await createCollection(deps, auth, {
    name: "Plans",
    items: [{ dataSourceId: notion, nodeId: "page-1" }],
  });
  if (!whole.ok || !part.ok) throw new Error("Collection creation failed");

  const run = await takeStorageSnapshots(deps);
  const usage = await usageOf(deps, auth);

  expect({ taken: run.taken, failed: run.failed }).toEqual({ taken: 1, failed: 0 });
  expect(usage).toEqual({
    day: "2026-11-24",
    takenAt: new Date("2026-11-24T03:00:00.000Z"),
    files: { count: 1, bytes: 10 },
    attachments: { count: 1, bytes: 7 },
    knowledge: { documents: 3, textBytes: 19, chunks: 3 },
    // Every workspace starts with its Company Collection (#946), empty here.
    collections: [
      {
        collectionId: expect.any(String),
        name: "Company",
        files: { count: 0, bytes: 0 },
        knowledge: { documents: 0, textBytes: 0, chunks: 0 },
        partial: false,
      },
      {
        collectionId: whole.value.id,
        name: "Handbook",
        files: { count: 0, bytes: 0 },
        knowledge: { documents: 2, textBytes: 9, chunks: 2 },
        partial: false,
      },
      {
        collectionId: part.value.id,
        name: "Plans",
        files: { count: 0, bytes: 0 },
        knowledge: { documents: 0, textBytes: 0, chunks: 0 },
        partial: true,
      },
    ],
  });
});

// fails if: a workspace's snapshot counts another's content, or someone who does not see Usage reads it
it("each workspace's snapshot is its own, and only who sees Usage reads it", async () => {
  const deps = makeTestDeps({ clock: at("2026-11-24T03:00:00.000Z") });
  const { auth: mine } = await workspaceWithContent(deps);
  const { auth: theirs } = await ownerOfNewWorkspace(deps, bob);
  const theirSource = deps.libraryIndex.addDataSource(theirs.workspaceId, { name: "Wiki", kind: "notion" });
  deps.libraryIndex.addDocument(theirSource, { documentId: "w", title: "W", text: "xyz" });
  const { auth: member } = await personIn(deps, mine.workspaceId, grace, "member");

  await takeStorageSnapshots(deps);

  expect(await usageOf(deps, theirs)).toEqual({
    day: "2026-11-24",
    takenAt: new Date("2026-11-24T03:00:00.000Z"),
    files: { count: 0, bytes: 0 },
    attachments: { count: 0, bytes: 0 },
    knowledge: { documents: 1, textBytes: 3, chunks: 1 },
    collections: [
      {
        collectionId: expect.any(String),
        name: "Company",
        files: { count: 0, bytes: 0 },
        knowledge: { documents: 0, textBytes: 0, chunks: 0 },
        partial: false,
      },
    ],
  });
  expect((await usageOf(deps, mine)).knowledge).toEqual({ documents: 3, textBytes: 19, chunks: 3 });
  expect(await readStorageUsage(deps, member)).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: a second run on the same day takes another snapshot or changes the one taken, or the next day takes none
it("one snapshot per workspace and day: a second run that day changes nothing, and the next day takes a new one", async () => {
  const deps = makeTestDeps({ clock: at("2026-11-24T03:00:00.000Z") });
  const { auth, notion } = await workspaceWithContent(deps);
  await takeStorageSnapshots(deps);
  deps.libraryIndex.addDocument(notion, { documentId: "page-3", title: "New", text: "1234" });

  const again = await takeStorageSnapshots({ ...deps, clock: at("2026-11-24T23:59:00.000Z") });
  const sameDay = await usageOf(deps, auth);
  const nextDay = await takeStorageSnapshots({ ...deps, clock: at("2026-11-25T00:01:00.000Z") });
  const latest = await usageOf(deps, auth);

  expect({ taken: again.taken, failed: again.failed }).toEqual({ taken: 0, failed: 0 });
  expect([sameDay.day, sameDay.knowledge]).toEqual(["2026-11-24", { documents: 3, textBytes: 19, chunks: 3 }]);
  expect({ taken: nextDay.taken, failed: nextDay.failed }).toEqual({ taken: 1, failed: 0 });
  expect([latest.day, latest.knowledge]).toEqual(["2026-11-25", { documents: 4, textBytes: 23, chunks: 4 }]);
});

// fails if: a service that does not answer erases the snapshot before, or a half snapshot is written
it("a service that does not answer leaves the snapshot before in place, and the next run takes the day's", async () => {
  const deps = makeTestDeps({ clock: at("2026-11-24T03:00:00.000Z") });
  const { auth } = await workspaceWithContent(deps);
  await takeStorageSnapshots(deps);
  const nextDay = { ...deps, clock: at("2026-11-25T03:00:00.000Z") };

  deps.libraryIndex.setStorageAnswering(false);
  const coreDown = await takeStorageSnapshots(nextDay);
  const afterCoreDown = await usageOf(deps, auth);
  deps.libraryIndex.setStorageAnswering(true);
  deps.librarySources.setStorageAnswering(false);
  const connectorsDown = await takeStorageSnapshots(nextDay);
  const afterConnectorsDown = await usageOf(deps, auth);
  deps.librarySources.setStorageAnswering(true);
  const back = await takeStorageSnapshots(nextDay);

  expect([coreDown.failed, connectorsDown.failed, back.taken]).toEqual([1, 1, 1]);
  expect([afterCoreDown.day, afterConnectorsDown.day]).toEqual(["2026-11-24", "2026-11-24"]);
  expect((await usageOf(deps, auth)).day).toBe("2026-11-25");
  expect(
    deps.logger.lines
      .filter((line) => line.msg === "storage snapshot failed")
      .map((line) => [line.workspaceId, line.service]),
  ).toEqual([
    [auth.workspaceId, "core"],
    [auth.workspaceId, "connectors"],
  ]);
});

// fails if: a run is not logged with its duration and outcome, or a name or a text reaches the logs
it("each run is logged with its duration and outcome, with ids and numbers only", async () => {
  const deps = makeTestDeps({ clock: at("2026-11-24T03:00:00.000Z") });
  await workspaceWithContent(deps);

  await takeStorageSnapshots(deps);

  const run = deps.logger.lines.find((line) => line.msg === "storage snapshots taken");
  expect(run).toMatchObject({ taken: 1, failed: 0 });
  expect(typeof run?.durationMs).toBe("number");
  const logged = JSON.stringify(deps.logger.lines);
  for (const secret of ["Secret plan", "Salaries.md", "abcde", "0123456789", "Handbook"]) {
    expect(logged).not.toContain(secret);
  }
});

// fails if: a workspace without a snapshot yet reads zeros as if it had been measured
it("a workspace not measured yet reads no snapshot", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);

  expect(await readStorageUsage(deps, auth)).toEqual({ ok: true, value: null });
});
