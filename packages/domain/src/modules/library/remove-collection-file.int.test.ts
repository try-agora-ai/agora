import { expect, it, vi } from "vitest";
import { err } from "../../platform/result.ts";
import type { LibrarySources } from "../../ports/library-sources.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { createCollection } from "./create-collection.ts";
import { getCollection } from "./get-collection.ts";
import { grantAccess } from "./grant-access.ts";
import { listLibraryFiles } from "./list-library-files.ts";
import { removeCollectionFile } from "./remove-collection-file.ts";
import { uploadCollectionFile } from "./upload-collection-file.ts";
import { uploadLibraryFile } from "./upload-library-file.ts";

// #955: whoever maintains a Collection, or an Owner, removes a file from the Collection's own folder (ADR-0101).

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const bob = { subject: "google-bob", email: "bob@acme.test", name: "Bob" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

const text = (value: string) => new TextEncoder().encode(value);

/** A restricted Collection maintained by Grace and read by Bob, with a file Grace sent to its folder. */
async function sentFile() {
  const deps = makeTestDeps();
  const { auth: owner } = await ownerOfNewWorkspace(deps, ada);
  const { auth: maintainer } = await personIn(deps, owner.workspaceId, grace, "member");
  const { auth: reader } = await personIn(deps, owner.workspaceId, bob, "member");
  const created = await createCollection(deps, owner, { name: "People", items: [] });
  if (!created.ok) throw new Error("Collection creation failed");
  const collectionId = created.value.id;
  await grantAccess(deps, owner, { collectionId, userId: maintainer.userId, role: "maintainer" });
  await grantAccess(deps, owner, { collectionId, userId: reader.userId });
  const sent = await uploadCollectionFile(deps, maintainer, collectionId, {
    name: "Salaries.md",
    content: text("# Salaries"),
  });
  if (!sent.ok) throw new Error(`Upload refused: ${sent.error.code}`);
  const connectionId = deps.librarySources.received[0]?.connectionId ?? "";
  const titles = async () => {
    const seen = await getCollection(deps, owner, collectionId);
    return seen.ok ? seen.value.items.map((item) => item.title) : [];
  };
  const listed = async () => (await deps.librarySources.listFiles(owner.workspaceId, connectionId)).map((f) => f.name);
  return { deps, owner, maintainer, reader, collectionId, fileId: sent.value.id, titles, listed };
}

// fails if: a maintainer cannot remove a file of the folder, or it stays an item or in the Connectors
it("a maintainer removes a file from the Collection's folder: it leaves the Collection and the Connectors", async () => {
  const { deps, maintainer, collectionId, fileId, titles, listed } = await sentFile();
  // Only the lines of the removal: the upload logged a change of the items too.
  deps.logger.lines.length = 0;

  expect(await removeCollectionFile(deps, maintainer, collectionId, fileId)).toEqual({ ok: true, value: undefined });

  expect(await titles()).toEqual([]);
  expect(await listed()).toEqual([]);
  // ADR-0014: ids only; the name of the file stays out of the logs.
  expect(deps.logger.lines.filter((line) => line.msg === "collection file removal")).toEqual([
    expect.objectContaining({
      workspaceId: `workspace_${maintainer.workspaceId}`,
      collectionId: `collection_${collectionId}`,
      fileId: `file_${fileId}`,
      actorId: `user_${maintainer.userId}`,
      outcome: "removed",
    }),
  ]);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "collection items changed", collectionId: `collection_${collectionId}` }),
  );
  expect(JSON.stringify(deps.logger.lines)).not.toContain("Salaries");
});

// fails if: an Owner, who maintains every Collection, cannot remove what a maintainer sent
it("an Owner removes a file a maintainer sent to the Collection", async () => {
  const { deps, owner, collectionId, fileId, titles, listed } = await sentFile();

  expect((await removeCollectionFile(deps, owner, collectionId, fileId)).ok).toBe(true);

  expect(await titles()).toEqual([]);
  expect(await listed()).toEqual([]);
});

// fails if: a reader removes, or the refusal reaches the Connectors
it("a reader of the Collection is refused before the Connectors are asked, and the file stays", async () => {
  const { deps, reader, collectionId, fileId, titles, listed } = await sentFile();
  const asked = vi.spyOn(deps.librarySources, "isFileListed");

  expect(await removeCollectionFile(deps, reader, collectionId, fileId)).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });

  expect(asked).not.toHaveBeenCalled();
  expect(await titles()).toEqual(["Salaries.md"]);
  expect(await listed()).toEqual(["Salaries.md"]);
});

// fails if: the Connectors not answering whether the folder lists the file is taken as an answer
it("the Connectors unable to say whether the folder lists the file answer source unavailable, and nothing changes", async () => {
  const { deps, maintainer, collectionId, fileId, titles, listed } = await sentFile();
  const sources: LibrarySources = deps.librarySources;
  vi.spyOn(sources, "isFileListed").mockResolvedValue(err({ code: "source_unavailable" as const }));

  expect(await removeCollectionFile(deps, maintainer, collectionId, fileId)).toEqual({
    ok: false,
    error: { code: "source_unavailable" },
  });
  expect(await titles()).toEqual(["Salaries.md"]);
  expect(await listed()).toEqual(["Salaries.md"]);
});

// fails if: a person who does not see the Collection, here or in another workspace, learns it exists or removes
it("a person who does not see the Collection gets not found, from this or another workspace", async () => {
  const { deps, owner, collectionId, fileId, titles, listed } = await sentFile();
  const { auth: outsider } = await personIn(deps, owner.workspaceId, zed, "member");
  const { auth: foreign } = await ownerOfNewWorkspace(deps, { ...zed, subject: "google-zed-2", email: "z@g.test" });
  const notFound = { ok: false, error: { code: "collection_not_found" } };

  expect(await removeCollectionFile(deps, outsider, collectionId, fileId)).toEqual(notFound);
  expect(await removeCollectionFile(deps, foreign, collectionId, fileId)).toEqual(notFound);

  expect(await titles()).toEqual(["Salaries.md"]);
  expect(await listed()).toEqual(["Salaries.md"]);
});

// fails if: a maintainer removes, through their Collection, a file of the workspace's Files or of another folder
it("a file that is not in this Collection's folder is not found and stays where it is", async () => {
  const { deps, owner, maintainer, collectionId, titles } = await sentFile();
  const handbook = await uploadLibraryFile(deps, owner, { name: "Handbook.md", content: text("# Handbook") });
  const other = await createCollection(deps, owner, { name: "Finance", items: [] });
  if (!handbook.ok || !other.ok) throw new Error("Setup failed");
  const budget = await uploadCollectionFile(deps, owner, other.value.id, { name: "Budget.md", content: text("# B") });
  if (!budget.ok) throw new Error("Upload refused");
  const notFound = { ok: false, error: { code: "file_not_found" } };

  expect(await removeCollectionFile(deps, maintainer, collectionId, handbook.value.id)).toEqual(notFound);
  expect(await removeCollectionFile(deps, owner, collectionId, budget.value.id)).toEqual(notFound);

  const files = await listLibraryFiles(deps, owner);
  expect(files.ok && files.value.files.map((file) => file.name)).toEqual(["Handbook.md"]);
  const finance = await getCollection(deps, owner, other.value.id);
  expect(finance.ok && finance.value.items.map((item) => item.title)).toEqual(["Budget.md"]);
  expect(await titles()).toEqual(["Salaries.md"]);
});

// fails if: a Collection that never had a file in its folder answers other than not found
it("a Collection without a folder has no file to remove", async () => {
  const { deps, owner, fileId } = await sentFile();
  const empty = await createCollection(deps, owner, { name: "Empty", items: [] });
  if (!empty.ok) throw new Error("Collection creation failed");

  expect(await removeCollectionFile(deps, owner, empty.value.id, fileId)).toEqual({
    ok: false,
    error: { code: "file_not_found" },
  });
});

// fails if: removing again removes something else, or answers as if it removed
it("removing the same file twice answers not found the second time", async () => {
  const { deps, maintainer, collectionId, fileId } = await sentFile();

  expect((await removeCollectionFile(deps, maintainer, collectionId, fileId)).ok).toBe(true);
  expect(await removeCollectionFile(deps, maintainer, collectionId, fileId)).toEqual({
    ok: false,
    error: { code: "file_not_found" },
  });
});

// fails if: the Connectors down leave the file listed while the answer says it was removed
it("the Connectors down answer source unavailable", async () => {
  const { deps, maintainer, collectionId, fileId, listed } = await sentFile();
  deps.librarySources.failRemovals();

  expect(await removeCollectionFile(deps, maintainer, collectionId, fileId)).toEqual({
    ok: false,
    error: { code: "source_unavailable" },
  });
  expect(await listed()).toEqual(["Salaries.md"]);
});

// fails if: the role is read only before the locks, so a maintainer demoted meanwhile still removes
it("a maintainer demoted while waiting for the workspace's lock is refused and the file stays", async () => {
  const { deps, maintainer, collectionId, fileId, titles, listed } = await sentFile();

  const [removed] = await holdingWorkspace(maintainer.workspaceId, async () => {
    const started = await startAndWait(1, () => removeCollectionFile(deps, maintainer, collectionId, fileId));
    await testWorker().db.$client.query(
      "update collection_grant set role = 'reader' where collection_id = $1 and user_id = $2",
      [collectionId, maintainer.userId],
    );
    return [started.pending];
  });

  expect(await removed).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await titles()).toEqual(["Salaries.md"]);
  expect(await listed()).toEqual(["Salaries.md"]);
});
