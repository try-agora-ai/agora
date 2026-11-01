import { expect, it } from "vitest";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { createApiClient } from "./api.ts";
import { readConnectionChoice } from "./collections.ts";

// #739: the Connection a new Collection starts from, and the roots its account sees.

const connection = (id: string) => ({
  id: `connection_0199e5c2-7f3a-7b4c-8d5e-6f708192a5${id}`,
  kind: "notion",
  name: "Notion",
  state: "authorized",
  connectedBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a5d1", name: "Ana Lima" },
  connectedAt: "2026-10-03T12:00:00.000Z",
  account: { id: "notion-workspace-1", name: "Acme HQ", email: null },
});
const FIRST = connection("c1");
const SECOND = connection("c2");
const ROOT = { id: "notion-0199e5c2-7f3a-7b4c-8d5e-6f708192a6c1", kind: "page", title: "Sales", selected: true };
const LISTED = { status: 200, body: { connections: [FIRST, SECOND] } };
const ROOTS = { status: 200, body: { roots: [ROOT], readAt: "2026-10-23T09:00:00.000Z", reading: false } };
const refused = (status: number, code: string) => ({
  status,
  body: { type: "about:blank", title: "Refused", status, code },
});

const read = (routes: Parameters<typeof fakeApiFetch>[0]) =>
  readConnectionChoice(createApiClient({ fetch: fakeApiFetch(routes).fetch }), SECOND.id, new AbortController().signal);

// fails if: another Connection of the list is taken for the one asked, or its roots are not the ones read
it("reads the Connection asked for among the others, with its roots", async () => {
  expect(
    await read({ "/api/library/connections": LISTED, [`/api/library/connections/${SECOND.id}/roots`]: ROOTS }),
  ).toEqual({
    connection: SECOND,
    roots: [ROOT],
  });
});

// fails if: a session that ended is taken for a Connection that cannot be read, or the other way round
it.each([
  ["the list says the session ended", refused(401, "unauthorized"), ROOTS, "signed-out"],
  ["the roots say the session ended", LISTED, refused(401, "unauthorized"), "signed-out"],
  ["the list fails", refused(500, "internal_error"), ROOTS, null],
  ["the roots are refused", LISTED, refused(404, "not_found"), null],
  ["the Connection is not listed", { status: 200, body: { connections: [FIRST] } }, ROOTS, null],
])("when %s, it reads %j", async (_, listed, roots, outcome) => {
  expect(
    await read({ "/api/library/connections": listed, [`/api/library/connections/${SECOND.id}/roots`]: roots }),
  ).toEqual(outcome);
});
