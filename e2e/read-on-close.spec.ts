import { expect } from "@playwright/test";
import { api, bodyOf, composer, conversation, test } from "./support/collaboration.ts";

// fails if: closing the tab waits for an in-flight read's response and loses the newer visible seq.
test("closing a tab persists seq 2 while the response for seq 1 is held", async ({ signIn }) => {
  const julia = await signIn("Julia Reis");
  const igor = await signIn("Igor Santos");
  const me = await bodyOf<{ user: { id: string } }>(await api(julia, "GET", "/me"), 200);
  const other = await bodyOf<{ user: { id: string } }>(await api(igor, "GET", "/me"), 200);
  const room = await bodyOf<{ id: string }>(
    await api(julia, "POST", "/rooms", { name: `Read on close ${crypto.randomUUID()}` }),
    201,
  );
  const path = `/rooms/${room.id}`;
  const added = await bodyOf<{ seq: number }>(
    await api(julia, "POST", `${path}/members`, { eventId: crypto.randomUUID(), userId: other.user.id }),
    201,
  );
  expect(added.seq).toBe(1);

  // Pause only the real response, after the API committed it. No request, cookie, Origin or body is replaced.
  const cdp = await julia.context.newCDPSession(julia.page);
  const held = Promise.withResolvers<void>();
  cdp.on("Fetch.requestPaused", (event) => {
    expect(JSON.parse(event.request.postData ?? "{}")).toEqual({ seq: 1 });
    expect(event.responseStatusCode).toBe(204);
    held.resolve();
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: `*${path}/read`, requestStage: "Response" }] });
  await julia.page.goto(path);
  await expect(composer(julia.page)).toBeVisible();
  await held.promise;

  const posted = await bodyOf<{ seq: number }>(
    await api(igor, "POST", `${path}/messages`, {
      eventId: crypto.randomUUID(),
      text: "@Julia Reis Read before closing",
      mentions: [{ type: "user", id: me.user.id }],
      mentionSpans: [{ type: "user", id: me.user.id, start: 0, end: 11 }],
    }),
    201,
  );
  expect(posted.seq).toBe(2);
  await expect(conversation(julia.page).getByTestId("message-text")).toContainText("Read before closing");
  const mentioned = async () => {
    const list = await bodyOf<{ rooms: Array<{ id: string; mentioned: boolean }> }>(
      await api(julia, "GET", "/rooms"),
      200,
    );
    return list.rooms.find((entry) => entry.id === room.id)?.mentioned;
  };
  expect(await mentioned()).toBe(true);

  await julia.page.close();
  expect(julia.page.isClosed()).toBe(true);
  // This reads persisted state from the real API after the page's JavaScript and CDP session are gone.
  await expect.poll(mentioned).toBe(false);
});
