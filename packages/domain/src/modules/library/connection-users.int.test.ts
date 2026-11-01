import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { connectedSources } from "../../testing/library.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { completeConnection } from "./complete-connection.ts";
import { listConnectionUsers } from "./connection-users.ts";
import { createCollection } from "./create-collection.ts";
import { listConnections } from "./list-connections.ts";
import { removeCollection } from "./remove-collection.ts";
import { setCollectionItems } from "./set-collection-items.ts";
import { startConnection } from "./start-connection.ts";

// #429: a Connection's "Used by", the Collections that hold any of its content, for whoever manages the Library.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

type TestDeps = ReturnType<typeof makeTestDeps>;

async function notionOf(deps: TestDeps, owner: AuthContext) {
  const sources = await connectedSources(deps, owner);
  const listed = await listConnections(deps, owner);
  const notion = listed.ok ? listed.value.find((each) => each.kind === "notion") : undefined;
  if (!notion) throw new Error("no Notion Connection");
  return { connectionId: notion.id, ...sources };
}

async function collection(deps: TestDeps, owner: AuthContext, name: string, items: Array<{ dataSourceId: string }>) {
  const created = await createCollection(deps, owner, { name, items });
  if (!created.ok) throw new Error(created.error.code);
  return created.value.id;
}

const names = (result: Awaited<ReturnType<typeof listConnectionUsers>>) =>
  result.ok ? result.value.map((each) => each.name) : result.error.code;

// fails if: Used by leaves out a Collection holding the Connection's content, lists one that only holds another's, one
// removed, or one whose item of it was taken out; lists one twice; or comes in another order than by name
it("lists the Collections that hold the Connection's content, once each, by name", async () => {
  const deps = makeTestDeps();
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  const { connectionId, notion, drive } = await notionOf(deps, owner);
  await collection(deps, owner, "product docs", [{ dataSourceId: notion }]);
  await collection(deps, owner, "Handbook", [{ dataSourceId: notion }, { dataSourceId: drive }]);
  await collection(deps, owner, "Drive only", [{ dataSourceId: drive }]);
  const removed = await collection(deps, owner, "Removed", [{ dataSourceId: notion }]);
  await removeCollection(deps, owner, removed);
  const emptied = await collection(deps, owner, "Emptied", [{ dataSourceId: notion }]);
  await setCollectionItems(deps, owner, emptied, [{ dataSourceId: drive }]);

  expect(names(await listConnectionUsers(deps, owner, connectionId))).toEqual(["Handbook", "product docs"]);
});

// fails if: a member, or someone of another workspace, learns a Connection exists or which Collections hold it
it("a member and another workspace get the Connection as not found", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const { connectionId, notion } = await notionOf(deps, owner.auth);
  await collection(deps, owner.auth, "Product docs", [{ dataSourceId: notion }]);
  const member = await personIn(deps, owner.auth.workspaceId, bea, "member");
  const outsider = await ownerOfNewWorkspace(deps, zed, "Globex");

  expect(names(await listConnectionUsers(deps, member.auth, connectionId))).toBe("connection_not_found");
  expect(names(await listConnectionUsers(deps, outsider.auth, connectionId))).toBe("connection_not_found");
});

// fails if: a Connection no Collection holds answers anything but an empty list
it("a Connection no Collection holds is used by none", async () => {
  const deps = makeTestDeps();
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  const { connectionId } = await notionOf(deps, owner);

  expect(names(await listConnectionUsers(deps, owner, connectionId))).toEqual([]);
});

// fails if: a Connection whose data source the Core has not given yet is refused, or said to be used
it("a Connection without its data source yet is used by none", async () => {
  const deps = makeTestDeps();
  const owner = (await ownerOfNewWorkspace(deps, ada)).auth;
  const started = await startConnection(deps, owner, { provider: "notion" });
  if (!started.ok) throw new Error(started.error.code);
  const back = deps.connectionCredentials.approve(started.value.authorizationUrl, {
    id: "notion-ws-1",
    name: "Acme",
    email: null,
  });
  const connected = await completeConnection(deps, owner, back);
  if (!connected.ok) throw new Error(connected.error.code);

  expect(names(await listConnectionUsers(deps, owner, connected.value.connectionId))).toEqual([]);
});
