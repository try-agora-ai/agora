import { expect, it, vi } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { removeMember } from "../identity/index.ts";
import { createCollection } from "./create-collection.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { listLibraryFiles } from "./list-library-files.ts";
import { revokeAccess } from "./revoke-access.ts";
import { uploadCollectionFile } from "./upload-collection-file.ts";

// #911: whoever maintains a Collection sends files straight to it (ADR-0101, amended); the content of Connections
// stays chosen by an Owner, and a maintainer never sees the Library's own list of files.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const bob = { subject: "google-bob", email: "bob@acme.test", name: "Bob" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

const text = (value: string) => new TextEncoder().encode(value);
const notes = { name: "Onboarding.md", content: text("# Onboarding") };

/** A workspace with a restricted Collection, Grace maintaining it and Bob reading it. */
async function area() {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: maintainer } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: reader } = await personIn(deps, owner.workspaceId, bob, "member");
  const created = await createCollection(deps, owner, { name: "People", items: [] });
  if (!created.ok) throw new Error("Collection creation failed");
  const collectionId = created.value.id;
  const granted = [
    await grantAccess(deps, owner, { collectionId, userId: maintainer.userId, role: "maintainer" }),
    await grantAccess(deps, owner, { collectionId, userId: reader.userId }),
  ];
  if (granted.some((result) => !result.ok)) throw new Error("Grant failed");
  return { deps, owner, maintainer, reader, collectionId };
}

// fails if: a maintainer cannot send, or the file does not become an item of that Collection
it("a maintainer sends a file to the Collection and it becomes one of its items", async () => {
  const { deps, maintainer, collectionId } = await area();

  const sent = await uploadCollectionFile(deps, maintainer, collectionId, notes);

  if (!sent.ok) throw new Error(`Upload refused: ${sent.error.code}`);
  expect(sent.value).toMatchObject({
    name: "Onboarding.md",
    kind: "md",
    sizeBytes: 12,
    status: "queued",
    uploadedBy: { id: maintainer.userId, name: "Grace" },
  });
  expect(deps.librarySources.received.map((file) => ({ name: file.name, uploadedBy: file.uploadedBy }))).toEqual([
    { name: "Onboarding.md", uploadedBy: maintainer.userId },
  ]);
  const [source] = await deps.libraryIndex.listDataSources(maintainer.workspaceId);
  const seen = await getCollection(deps, maintainer, collectionId);
  expect(seen.ok && seen.value.items).toEqual([
    { dataSourceId: source?.id, nodeId: `file_${sent.value.id}`, title: "Onboarding.md", nodeKind: "file" },
  ]);
  // ADR-0014: ids and numbers only; the name and the text of the file stay out of the logs.
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "collection file sent",
      workspaceId: `workspace_${maintainer.workspaceId}`,
      collectionId: `collection_${collectionId}`,
      fileId: `file_${sent.value.id}`,
      actorId: `user_${maintainer.userId}`,
      sizeBytes: 12,
      kind: "md",
    }),
  );
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Onboarding");
});

// fails if: sending to a Collection lets the maintainer read the Library's list of every file
it("a maintainer who sent a file still cannot list the Library's files", async () => {
  const { deps, maintainer, collectionId } = await area();

  expect((await uploadCollectionFile(deps, maintainer, collectionId, notes)).ok).toBe(true);

  expect(await listLibraryFiles(deps, maintainer)).toEqual({ ok: false, error: { code: "forbidden" } });
});

// fails if: an Owner, who maintains every Collection, is refused
it("an Owner sends a file to a Collection without a grant", async () => {
  const { deps, owner, collectionId } = await area();

  const sent = await uploadCollectionFile(deps, owner, collectionId, notes);

  expect(sent.ok).toBe(true);
  const seen = await getCollection(deps, owner, collectionId);
  expect(seen.ok && seen.value.items.map((item) => item.title)).toEqual(["Onboarding.md"]);
});

// fails if: a reader sends, or reaches the Connectors before being refused
it("a reader of the Collection is refused before anything reaches the Connectors", async () => {
  const { deps, reader, collectionId } = await area();

  const sent = await uploadCollectionFile(deps, reader, collectionId, { name: "Photo.png", content: text("x") });

  expect(sent).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(deps.librarySources.received).toEqual([]);
  expect(await deps.libraryIndex.listDataSources(reader.workspaceId)).toEqual([]);
});

// fails if: a person of another workspace, or one without a grant on a restricted Collection, learns it exists
it("a person who does not see the Collection gets not found, from this or another workspace", async () => {
  const { deps, owner, collectionId } = await area();
  const { auth: outsider } = await personIn(deps, owner.workspaceId, zed, "member");
  const { auth: foreign } = await ownerOfNewWorkspace(deps, { ...zed, subject: "google-zed-2", email: "z@g.test" });

  expect(await uploadCollectionFile(deps, outsider, collectionId, notes)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(await uploadCollectionFile(deps, foreign, collectionId, notes)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(deps.librarySources.received).toEqual([]);
});

// fails if: maintaining one Collection lets the person send to another one they only read
it("a maintainer of one Collection cannot send to another Collection they read", async () => {
  const { deps, owner, maintainer } = await area();
  const other = await createCollection(deps, owner, { name: "Finance", audience: "open", items: [] });
  if (!other.ok) throw new Error("Collection creation failed");

  const sent = await uploadCollectionFile(deps, maintainer, other.value.id, notes);

  expect(sent).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(deps.librarySources.received).toEqual([]);
});

// fails if: a grant taken back, or leaving the workspace, still lets the person send
it("a maintainer whose grant was taken back, or who left the workspace, no longer sends", async () => {
  const { deps, owner, maintainer, reader, collectionId } = await area();
  await grantAccess(deps, owner, { collectionId, userId: reader.userId, role: "maintainer" });
  expect((await revokeAccess(deps, owner, { collectionId, userId: maintainer.userId })).ok).toBe(true);
  expect((await removeMember(deps, owner, { userId: reader.userId }, async () => undefined)).ok).toBe(true);

  expect(await uploadCollectionFile(deps, maintainer, collectionId, notes)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(await uploadCollectionFile(deps, reader, collectionId, notes)).toEqual({
    ok: false,
    error: { code: "collection_not_found" },
  });
  expect(deps.librarySources.received).toEqual([]);
});

// fails if: the size and type checks of the Library do not hold for a file sent to a Collection
it("a file too large or of a type the Library does not take is refused before the Connectors", async () => {
  const { deps, maintainer, collectionId } = await area();
  const small = { ...deps, libraryUpload: { ...deps.libraryUpload, maxBytes: 4 } };

  expect(await uploadCollectionFile(small, maintainer, collectionId, notes)).toEqual({
    ok: false,
    error: { code: "file_too_large" },
  });
  expect(await uploadCollectionFile(deps, maintainer, collectionId, { name: "Photo.png", content: text("x") })).toEqual(
    { ok: false, error: { code: "file_type_not_supported" } },
  );
  expect(
    await uploadCollectionFile(deps, maintainer, collectionId, {
      name: "Broken.txt",
      content: new Uint8Array([0xff, 0xfe, 0xfd]),
    }),
  ).toEqual({ ok: false, error: { code: "file_type_not_supported" } });
  expect(deps.librarySources.received).toEqual([]);
});

// fails if: the limit is exclusive, so a file of exactly the limit is refused
it("a file of exactly the limit is sent", async () => {
  const { deps, maintainer, collectionId } = await area();
  const exact = { ...deps, libraryUpload: { ...deps.libraryUpload, maxBytes: 12 } };

  const sent = await uploadCollectionFile(exact, maintainer, collectionId, notes);

  expect(sent.ok && sent.value.sizeBytes).toBe(12);
});

// fails if: a grant taken back while the file travels to the Connectors still adds it, or leaves it in the Library
it("a maintainer demoted while the file is stored gets no item, and the stored file is taken back", async () => {
  const { deps, owner, maintainer, collectionId } = await area();
  // The Owner makes the maintainer a reader right after the Connectors stored the file.
  const store = deps.librarySources.storeFile.bind(deps.librarySources);
  vi.spyOn(deps.librarySources, "storeFile").mockImplementation(async (input) => {
    const stored = await store(input);
    await grantAccess(deps, owner, { collectionId, userId: maintainer.userId, role: "reader" });
    return stored;
  });

  const sent = await uploadCollectionFile(deps, maintainer, collectionId, notes);

  expect(sent).toEqual({ ok: false, error: { code: "forbidden" } });
  const seen = await getCollection(deps, owner, collectionId);
  expect(seen.ok && seen.value.items).toEqual([]);
  const listed = await listLibraryFiles(deps, owner);
  expect(listed.ok && listed.value.files).toEqual([]);
  const [stored] = deps.librarySources.received;
  expect(stored?.name).toBe("Onboarding.md");
  expect(deps.logger.lines.filter((line) => line.msg === "collection file refused")).toEqual([
    expect.objectContaining({
      workspaceId: `workspace_${maintainer.workspaceId}`,
      collectionId: `collection_${collectionId}`,
      fileId: expect.stringMatching(/^file_/),
      actorId: `user_${maintainer.userId}`,
      outcome: "forbidden",
      removed: true,
    }),
  ]);
});

// fails if: the role is read only before the locks, so a maintainer demoted meanwhile still reaches the Connectors
it("a maintainer demoted while waiting for the workspace's lock is refused before the Connectors", async () => {
  const { deps, maintainer, collectionId } = await area();

  // The pending upload comes back wrapped: returned bare, the lock would be held until it finished.
  const [sent] = await holdingWorkspace(maintainer.workspaceId, async () => {
    const started = await startAndWait(1, () => uploadCollectionFile(deps, maintainer, collectionId, notes));
    await testWorker().db.$client.query(
      "update collection_grant set role = 'reader' where collection_id = $1 and user_id = $2",
      [collectionId, maintainer.userId],
    );
    return [started.pending];
  });

  expect(await sent).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(deps.librarySources.received).toEqual([]);
  expect(await deps.libraryIndex.listDataSources(maintainer.workspaceId)).toEqual([]);
});
