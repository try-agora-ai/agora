import { Problem, WorkspaceResponse } from "@agora/contracts";
import { type Deps, type LibraryService, ServiceUnavailableError } from "@agora/domain";
import { makeTestDeps, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #652: with a service of the Library down, the screens that need it get an answer that says so, which the web shows
// as the Library unavailable with "Try again", instead of an internal error.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
/**
 * A service of the Library that is down, as its adapter reports it (the adapters' own tests prove the translation from
 * the network): every call rejects with the service unavailable. The test's identity fakes the network for the whole
 * test, so an address where nothing listens is not reachable from here.
 */
function down<T extends object>(service: LibraryService): T {
  // Every method the port has is answered by the trap, so the empty target is never read.
  const target: T = Object.create(null);
  return new Proxy(target, {
    get: () => async () => {
      throw new ServiceUnavailableError(service, `The ${service} did not answer`);
    },
  });
}

const UNAVAILABLE = {
  type: "about:blank",
  status: 503,
  code: "library_unavailable",
  title: "Library unavailable",
  detail: "The Library is unavailable right now. Try again in a moment.",
};

// fails if: with the Core down, New collection's list of sources, creating a Collection or sending a file answers an
// internal error, says which service or why, or is not counted by the service (#652)
it("with the Core down, browsing the sources, creating a Collection and sending a file answer 503 library_unavailable", async () => {
  const deps = makeTestDeps();
  const app = createApp({ ...deps, libraryIndex: down<Deps["libraryIndex"]>("core") });
  const session = await signIn(deps, "google", ada);
  await expectJson(
    await app.request("/workspaces", {
      method: "POST",
      headers: { ...Object.fromEntries(session), "content-type": "application/json" },
      body: JSON.stringify({ name: "Acme" }),
    }),
    201,
    WorkspaceResponse,
  );
  const form = new FormData();
  form.set("file", new File(["# Notes"], "Notes.md"));

  const answers = [
    await app.request("/library/data-sources", { headers: session }),
    await app.request("/collections", {
      method: "POST",
      headers: { ...Object.fromEntries(session), "content-type": "application/json" },
      body: JSON.stringify({
        name: "Sales",
        items: [{ dataSourceId: "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5" }],
      }),
    }),
    await app.request("/library/files", { method: "POST", headers: session, body: form }),
  ];

  for (const answer of answers)
    expect(await expectJson(answer, 503, Problem)).toEqual({ ...UNAVAILABLE, requestId: expect.any(String) });
  expect(
    deps.logger.lines
      .filter((line) => line.msg === "library service unavailable")
      .map(({ service, path }) => ({ service, path })),
  ).toEqual([
    { service: "core", path: "/library/data-sources" },
    { service: "core", path: "/collections" },
    { service: "core", path: "/library/files" },
  ]);
  expect(deps.logger.lines.filter((line) => line.msg === "unhandled error")).toEqual([]);
});

// fails if: with the Connectors down, sending a file answers an internal error instead of the Library unavailable
it("with the Connectors down, sending a file answers 503 library_unavailable", async () => {
  const deps = makeTestDeps();
  const app = createApp({ ...deps, librarySources: down<Deps["librarySources"]>("connectors") });
  const session = await signIn(deps, "google", ada);
  await app.request("/workspaces", {
    method: "POST",
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    body: JSON.stringify({ name: "Acme" }),
  });
  const form = new FormData();
  form.set("file", new File(["# Notes"], "Notes.md"));

  const sent = await app.request("/library/files", { method: "POST", headers: session, body: form });

  expect(await expectJson(sent, 503, Problem)).toEqual({ ...UNAVAILABLE, requestId: expect.any(String) });
  expect(
    deps.logger.lines.filter((line) => line.msg === "library service unavailable").map(({ service }) => service),
  ).toEqual(["connectors"]);
});
