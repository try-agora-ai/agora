import { expect, it } from "vitest";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { createApiClient, fetchCollectionPeople, renameCollection, setCollectionGrantRole } from "./api.ts";

const ID = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a4c1";
const USER = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a4b1";
// fails if: renaming adds an omitted description or drops a new or cleared one
it("sends description only when supplied, including clearing it", async () => {
  const api = fakeApiFetch({ [`PATCH /api/collections/${ID}`]: { status: 204, body: null } });
  const client = createApiClient({ fetch: api.fetch });
  expect(await renameCollection(client, ID, "Docs")).toEqual({ ok: true, value: null });
  expect(await renameCollection(client, ID, "Docs", "Notes")).toEqual({ ok: true, value: null });
  expect(await renameCollection(client, ID, "Docs", "")).toEqual({ ok: true, value: null });
  expect(api.bodies).toEqual([
    { name: "Docs" },
    { name: "Docs", description: "Notes" },
    { name: "Docs", description: "" },
  ]);
});
// fails if: the role or either public id is lost, or PATCH does not reach the grant endpoint
it.each(["reader", "maintainer"] as const)("sets the %s role only in the requested Collection", async (role) => {
  const api = fakeApiFetch({ [`PATCH /api/collections/${ID}/grants/${USER}`]: { status: 204, body: null } });
  const client = createApiClient({ fetch: api.fetch });
  expect(await setCollectionGrantRole(client, ID, USER, role)).toEqual({ ok: true, value: null });
  expect(api.requests).toEqual([`PATCH /api/collections/${ID}/grants/${USER}`]);
  expect(api.bodies).toEqual([{ role }]);
});
// fails if: the Collection's people endpoint, parsed people or cancellation signal is dropped
it("reads scoped candidates with its cancellation signal", async () => {
  const body = {
    people: [
      {
        userId: USER,
        name: "Bruno",
        email: "bruno@acme.test",
        photoVersion: null,
        role: "member",
        canCreateAgents: false,
        allowedToCreateAgents: false,
      },
    ],
  };
  const api = fakeApiFetch({ [`/api/collections/${ID}/people`]: { status: 200, body } });
  const client = createApiClient({ fetch: api.fetch });
  const reading = new AbortController();
  expect(await fetchCollectionPeople(client, ID, reading.signal)).toEqual({ ok: true, value: body });
  expect(api.requests).toEqual([`GET /api/collections/${ID}/people`]);
  expect(api.signals[0]?.aborted).toBe(false);
  reading.abort();
  expect(api.signals[0]?.aborted).toBe(true);
});
// fails if: candidates accept a malformed body or confuse an ended session with missing Collection access
it.each([
  [401, "unauthenticated"],
  [404, "unexpected"],
  [500, "unavailable"],
  [200, "unexpected"],
] as const)("candidate status %i means %s", async (status, failure) => {
  const api = fakeApiFetch({ [`/api/collections/${ID}/people`]: { status, body: {} } });
  expect(await fetchCollectionPeople(createApiClient({ fetch: api.fetch }), ID)).toEqual({ ok: false, failure });
});
