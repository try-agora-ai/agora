import { Problem, ReactionsResponse, RoomCreatedResponse, RoomEvent, WorkspaceResponse } from "@agora/contracts";
import { makeTestDeps, ownerOfNewWorkspace, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// fails if: a person's reaction is not stored and returned as a Room event
it("a person reacts to a message and reads the reaction after reopening", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const session = await signIn(deps, "google", { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const headers = { ...Object.fromEntries(session), "content-type": "application/json" };
  await expectJson(
    await app.request("/workspaces", { method: "POST", headers, body: JSON.stringify({ name: "Acme" }) }),
    201,
    WorkspaceResponse,
  );
  const room = await expectJson(
    await app.request("/rooms", { method: "POST", headers, body: JSON.stringify({ name: "Launch" }) }),
    201,
    RoomCreatedResponse,
  );
  const message = await expectJson(
    await app.request(`/rooms/${room.id}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000001", text: "Ready" }),
    }),
    201,
    RoomEvent,
  );
  const response = await app.request(`/rooms/${room.id}/reactions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000002", messageSeq: message.seq, emoji: "👍" }),
  });
  expect(response.status).toBe(201);
  const event = await expectJson(response, 201, RoomEvent);
  expect(event).toMatchObject({ type: "reaction.changed", payload: { messageSeq: message.seq, emoji: "👍" } });
  const reopened = await app.request(`/rooms/${room.id}/reactions?seqs=${message.seq}`, { headers });
  expect(reopened.status).toBe(200);
  expect(await expectJson(reopened, 200, ReactionsResponse)).toEqual({
    lastSeq: event.seq,
    reactions: [{ messageSeq: message.seq, userId: event.author.type === "user" ? event.author.id : "", emoji: "👍" }],
  });
  expect(JSON.stringify(deps.logger.lines)).not.toContain("👍");
});

// fails if: invalid emojis reach the log, authentication is skipped, or another workspace learns about the Room
it("the reaction boundary validates the palette, requires a session and hides other workspaces", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const ada = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const outsider = await ownerOfNewWorkspace(
    deps,
    { subject: "other", email: "other@globex.test", name: "Other" },
    "Globex",
  );
  const headers = { ...Object.fromEntries(ada.headers), "content-type": "application/json" };
  const created = await expectJson(
    await app.request("/rooms", { method: "POST", headers, body: JSON.stringify({ name: "Launch" }) }),
    201,
    RoomCreatedResponse,
  );
  const path = `/rooms/${created.id}/reactions`;
  const body = JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000005", messageSeq: 1, emoji: "👍" });
  expect(
    (
      await expectJson(
        await app.request(path, {
          method: "POST",
          headers: { origin: deps.webOrigin, "content-type": "application/json" },
          body,
        }),
        401,
        Problem,
      )
    ).code,
  ).toBe("unauthorized");
  expect(
    (
      await expectJson(
        await app.request(path, {
          method: "POST",
          headers: { ...Object.fromEntries(outsider.headers), "content-type": "application/json" },
          body,
        }),
        404,
        Problem,
      )
    ).code,
  ).toBe("not_found");
  expect(
    (await expectJson(await app.request(`${path}?seqs=1`, { headers: outsider.headers }), 404, Problem)).code,
  ).toBe("not_found");
  expect(
    (
      await expectJson(
        await app.request(path, {
          method: "POST",
          headers,
          body: JSON.stringify({ eventId: "0199e5c2-7f3a-7b4c-8d5f-000000000006", messageSeq: 1, emoji: "🔥" }),
        }),
        400,
        Problem,
      )
    ).code,
  ).toBe("validation_failed");
  expect(JSON.stringify(deps.logger.lines)).not.toMatch(/👍|🔥/);
});
