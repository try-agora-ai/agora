import { ConnectorsContract, Problem, toPublicId } from "@agora/contracts";
import { setWorkspacePlan, takeStorageSnapshots } from "@agora/domain";
import { makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// ADR-0159 (#1350): the Connectors ask the API, with the token it sends them, whether a workspace may index more.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const TOKEN = "token-the-api-uses-on-the-connectors-0000";
const on = { enforcement: "on", runReserveMillicredits: 5_000 } as const;
const byGabriel = { actor: "operator:gabriel" };

const ask = (app: ReturnType<typeof createApp>, workspaceId: string, token: string | null = TOKEN) =>
  app.request(`/internal/connectors/workspaces/${toPublicId("workspace", workspaceId)}/indexing`, {
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
  });

/** A workspace whose snapshot measured `chunks` chunks: one-chunk documents in a Notion source. */
async function workspaceWith(deps: TestDeps, person: typeof ada, name: string, chunks: number) {
  const { auth } = await ownerOfNewWorkspace(deps, person, name);
  const source = deps.libraryIndex.addDataSource(auth.workspaceId, { name: "Notion", kind: "notion" });
  for (let i = 0; i < chunks; i++) {
    deps.libraryIndex.addDocument(source, { documentId: `page_${i}`, title: `Page ${i}`, text: "x" });
  }
  return { workspaceId: auth.workspaceId };
}

// fails if: a workspace at its plan's limit of chunks is let index more, or one within it is stopped, or one
// workspace's measure answers for another (issue #1350)
it("answers whether each workspace may index more, by its own plan and snapshot", async () => {
  const deps = makeTestDeps({ billing: on, connectorsToken: TOKEN });
  const app = createApp(deps);
  const acme = await workspaceWith(deps, ada, "Acme", 10_000);
  const globex = await workspaceWith(deps, linus, "Globex", 9_999);
  await takeStorageSnapshots(deps);
  await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });
  await setWorkspacePlan(deps, globex, { plan: "trial", ...byGabriel });

  expect(await expectJson(await ask(app, acme.workspaceId), 200, ConnectorsContract.IndexingResponse)).toEqual({
    allowed: false,
  });
  expect(await expectJson(await ask(app, globex.workspaceId), 200, ConnectorsContract.IndexingResponse)).toEqual({
    allowed: true,
  });
});

// fails if: a workspace on the internal plan is ever stopped from indexing (issue #1350)
it("a workspace on the internal plan may always index", async () => {
  const deps = makeTestDeps({ billing: on, connectorsToken: TOKEN });
  const app = createApp(deps);
  const acme = await workspaceWith(deps, ada, "Acme", 10_001);
  await takeStorageSnapshots(deps);

  expect(await expectJson(await ask(app, acme.workspaceId), 200, ConnectorsContract.IndexingResponse)).toEqual({
    allowed: true,
  });
});

// fails if: the route answers without the Connectors' token, or exists when the Connectors are not configured
it("answers only with the Connectors' token, and is not there without it configured", async () => {
  const deps = makeTestDeps({ billing: on, connectorsToken: TOKEN });
  const app = createApp(deps);
  const acme = await workspaceWith(deps, ada, "Acme", 0);

  expect((await expectJson(await ask(app, acme.workspaceId, null), 401, Problem)).code).toBe("unauthorized");
  expect((await expectJson(await ask(app, acme.workspaceId, `${TOKEN}x`), 401, Problem)).code).toBe("unauthorized");

  const unconfigured = createApp(makeTestDeps({ billing: on }));
  expect((await expectJson(await ask(unconfigured, acme.workspaceId), 404, Problem)).code).toBe("not_found");
});
