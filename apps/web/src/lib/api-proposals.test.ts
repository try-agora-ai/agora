import { expect, it } from "vitest";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { acceptProposal, createApiClient, declineProposal } from "./api.ts";

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a001";
const PROPOSAL = "proposal_0199e5c2-7f3a-7b4c-8d5e-6f708192a002";
const path = `/api/conversations/${ROOM}/proposals/${PROPOSAL}`;

// fails if: an expired session while declining is shown as an unknown failure and leaves the signed-in screen open
it("declining with an expired session asks the app to sign out", async () => {
  const api = fakeApiFetch({ [`POST ${path}/decline`]: { status: 401, body: {} } });
  expect(await declineProposal(createApiClient({ fetch: api.fetch }), ROOM, PROPOSAL)).toEqual({
    ok: false,
    failure: "unauthenticated",
  });
});

// fails if: either decision loses the server's validation message or attributes a non-field error to a field
it.each(["accept", "decline"] as const)(
  "%s keeps validation and transport failures distinguishable",
  async (action) => {
    const cases = [
      ...[400, 403, 404, 409, 422].map((status) => ({
        response: {
          status,
          body: {
            type: "about:blank",
            title: "Refused",
            status,
            code: "validation_failed",
            detail: "name: Choose another name.",
          },
        },
        expected: { ok: false, failure: "refused", field: "name", message: "Choose another name." },
      })),
      {
        response: {
          status: 409,
          body: { type: "about:blank", title: "Already decided", status: 409, code: "proposal_decided" },
        },
        expected: { ok: false, failure: "refused", field: null, message: "Already decided" },
      },
      {
        response: {
          status: 422,
          body: {
            type: "about:blank",
            title: "Refused",
            status: 422,
            code: "validation_failed",
            detail: "Unknown: Keep this whole message.",
          },
        },
        expected: { ok: false, failure: "refused", field: null, message: "Unknown: Keep this whole message." },
      },
      { response: { status: 409, body: {} }, expected: { ok: false, failure: "unexpected" } },
      { response: new TypeError("Offline"), expected: { ok: false, failure: "unreachable" } },
    ];
    const api = fakeApiFetch({ [`POST ${path}/${action}`]: cases.map(({ response }) => response) });
    const client = createApiClient({ fetch: api.fetch });
    for (const { expected } of cases) {
      expect(
        await (action === "accept" ? acceptProposal(client, ROOM, PROPOSAL) : declineProposal(client, ROOM, PROPOSAL)),
      ).toEqual(expected);
    }
    expect(api.requests).toEqual(Array(cases.length).fill(`POST ${path}/${action}`));
  },
);

// fails if: a successful decline cannot be distinguished from an unexpected HTTP response
it.each([
  [204, null, { ok: true, value: null }],
  [200, {}, { ok: false, failure: "unexpected" }],
  [
    500,
    { type: "about:blank", title: "Server failed", status: 500, code: "validation_failed" },
    { ok: false, failure: "unexpected" },
  ],
])("decline status %i returns the documented decision result", async (status, body, expected) => {
  const api = fakeApiFetch({ [`POST ${path}/decline`]: { status, body } });
  expect(await declineProposal(createApiClient({ fetch: api.fetch }), ROOM, PROPOSAL)).toEqual(expected);
});

// fails if: a field marker embedded in prose or followed by another line is mistaken for the field's validation error
it.each(["Prefix name: Keep the whole detail.", "name: First line.\nAnother line."])(
  "validation preserves non-field detail %j",
  async (detail) => {
    const api = fakeApiFetch({
      [`POST ${path}/accept`]: {
        status: 422,
        body: { type: "about:blank", title: "Invalid", status: 422, code: "validation_failed", detail },
      },
    });
    expect(await acceptProposal(createApiClient({ fetch: api.fetch }), ROOM, PROPOSAL)).toEqual({
      ok: false,
      failure: "refused",
      field: null,
      message: detail,
    });
  },
);
