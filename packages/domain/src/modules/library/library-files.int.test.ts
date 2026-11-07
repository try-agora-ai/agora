import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingWorkspace, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { testWorker } from "../../testing/worker.ts";
import { listLibraryFiles } from "./list-library-files.ts";
import { uploadLibraryFile } from "./upload-library-file.ts";

// #246: the files an Owner sends to the Library, and the Connection of the files that holds them.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };

const text = (value: string) => new TextEncoder().encode(value);

// fails if: a member reaches the Connectors by calling the use case directly, or a Connection is created for them
it("a member calling the use case directly is refused, and no Connection nor data source is created", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");

  const sent = await uploadLibraryFile(deps, member.auth, { name: "Notes.md", content: text("# Notes") });

  expect(sent).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(await listLibraryFiles(deps, member.auth)).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(deps.librarySources.received).toEqual([]);
  expect(await deps.libraryIndex.listDataSources(owner.auth.workspaceId)).toEqual([]);
});

// fails if: the session's role decides instead of the one in the database, so a demoted Owner keeps sending
it("an Owner demoted after signing in no longer sends a file with the session of before", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  await personIn(deps, owner.auth.workspaceId, grace, "owner");
  await testWorker().db.$client.query("update workspace_member set role = 'member' where user_id = $1", [
    owner.auth.userId,
  ]);

  const sent = await uploadLibraryFile(deps, owner.auth, { name: "Plan.md", content: text("# Plan") });

  expect(sent).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(deps.librarySources.received).toEqual([]);
});

// fails if: two first files sent at the same time create two Connections of the files, or two data sources
it("five files sent at the same time to a workspace without the Connection of the files create one Connection", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);

  // The workspace row is held until all five wait on it: they then look for the Connection together and meet at the
  // unique index, instead of taking turns by luck of the scheduler.
  const pending = await holdingWorkspace(owner.auth.workspaceId, async () => {
    const started = [];
    for (let n = 1; n <= 5; n++) {
      const content = text(`note ${n}`);
      started.push(
        await startAndWait(n, () => uploadLibraryFile(deps, owner.auth, { name: `Note ${n}.txt`, content })),
      );
    }
    return started.map((operation) => operation.pending);
  });
  const sent = await Promise.all(pending);

  expect(sent.filter((result) => !result.ok)).toEqual([]);
  const connections = await testWorker().db.$client.query(
    "select data_source_id from connection where workspace_id = $1",
    [owner.auth.workspaceId],
  );
  expect(connections.rowCount).toBe(1);
  const dataSources = await deps.libraryIndex.listDataSources(owner.auth.workspaceId);
  expect(dataSources.map((source) => ({ id: source.id, name: source.name, kind: source.kind }))).toEqual([
    { id: connections.rows[0].data_source_id, name: "Files", kind: "upload" },
  ]);
  expect(new Set(deps.librarySources.received.map((file) => `${file.connectionId} ${file.dataSourceId}`)).size).toBe(1);
  const listed = await listLibraryFiles(deps, owner.auth);
  expect(listed.ok && listed.value.files.length).toBe(5);
});

// fails if: the checks of size and type shared with the files sent to a Collection (#911) stop holding for the Library
it("an Owner's file too large, of a type the Library does not take, or not UTF-8 text never reaches the Connectors", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const small = { ...deps, libraryUpload: { ...deps.libraryUpload, maxBytes: 4 } };

  expect(await uploadLibraryFile(small, owner.auth, { name: "Plan.md", content: text("# Plan") })).toEqual({
    ok: false,
    error: { code: "file_too_large" },
  });
  expect(await uploadLibraryFile(deps, owner.auth, { name: "Photo.png", content: text("x") })).toEqual({
    ok: false,
    error: { code: "file_type_not_supported" },
  });
  expect(
    await uploadLibraryFile(deps, owner.auth, { name: "Notes.txt", content: new Uint8Array([0xff, 0xfe, 0xfd]) }),
  ).toEqual({ ok: false, error: { code: "file_type_not_supported" } });
  expect(deps.librarySources.received).toEqual([]);
  expect(await deps.libraryIndex.listDataSources(owner.auth.workspaceId)).toEqual([]);
});
