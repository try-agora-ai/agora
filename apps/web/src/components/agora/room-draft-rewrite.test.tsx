import { PostMessageBody } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #709 (d2), ADR-0084: "Write with AI" in the Room's composer. The draft goes to the API, the suggestion comes back,
// and only the person's choice puts it in the composer; nothing is sent by it.

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const MAYA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const REWRITES = `POST /api/rooms/${ROOM_ID}/draft-rewrites`;
const MESSAGES = `POST /api/rooms/${ROOM_ID}/messages`;

// jsdom has no ResizeObserver; the menu gives the focus back to its button, whose tooltip measures its arrow with one.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0]) {
  const live = fakeRealtime();
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    ...routes,
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={roomAs(
        {
          id: ROOM_ID,
          name: "Product launch",
          createdAt: "2026-10-02T10:00:00.000Z",
          members: [
            { userId: ADA.id, name: ADA.name, role: "admin" },
            { userId: MAYA, name: "Maya Reis", role: "member" },
          ],
          agents: [],
        },
        ADA.id,
      )}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return api;
}

const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const write = (text: string) => fireEvent.change(message(), { target: { value: text } });
async function ask(style: string) {
  fireEvent.pointerDown(screen.getByRole("button", { name: "Write with AI" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: style }));
}
const problem = (status: number, code: string, detail: string) => ({
  status,
  body: { type: "about:blank", status, code, title: "Refused", detail },
});

// fails if: the suggestion replaces the draft before the person takes it, a rewrite sends a message, or Replace does
// not put the suggestion in the composer
it("Fix shows the suggestion, and only Replace puts it in the composer, unsent", async () => {
  const api = renderRoom({ [REWRITES]: { status: 200, body: { text: "We ship on Friday." } } });
  await screen.findByRole("textbox", { name: "Message" });
  write("we ship friday");

  await ask("Fix");

  const suggestion = await screen.findByRole("region", { name: "Suggestion" });
  expect(suggestion).toHaveTextContent("We ship on Friday.");
  expect(message().value).toBe("we ship friday");
  expect(api.bodies.at(-1)).toEqual({ text: "we ship friday", style: "fix" });
  fireEvent.click(within(suggestion).getByRole("button", { name: "Replace" }));
  expect(message().value).toBe("We ship on Friday.");
  expect(message()).toHaveFocus();
  expect(screen.queryByRole("region", { name: "Suggestion" })).toBeNull();
  expect(api.requests).not.toContain(MESSAGES);
});

// fails if: discarding the suggestion changes the draft, or leaves the suggestion there
it("Discard leaves the draft as it was", async () => {
  renderRoom({ [REWRITES]: { status: 200, body: { text: "We ship on Friday." } } });
  await screen.findByRole("textbox", { name: "Message" });
  write("we ship friday");

  await ask("Fix");
  fireEvent.click(
    within(await screen.findByRole("region", { name: "Suggestion" })).getByRole("button", { name: "Discard" }),
  );

  expect(message().value).toBe("we ship friday");
  expect(screen.queryByRole("region", { name: "Suggestion" })).toBeNull();
});

// fails if: a style asks the API for another, or the person is not told the draft is being rewritten
it.each([
  ["Shorten", "shorten"],
  ["More formal", "formal"],
])("%s asks for the %s style, saying it is working", async (label, style) => {
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = renderRoom({ [REWRITES]: answer.promise });
  await screen.findByRole("textbox", { name: "Message" });
  write("a draft");

  await ask(label);

  expect(await screen.findByRole("status", { name: "Write with AI" })).toHaveTextContent("Rewriting…");
  await act(async () => answer.resolve({ status: 200, body: { text: "Done." } }));
  expect(api.bodies.at(-1)).toEqual({ text: "a draft", style });
  expect(await screen.findByRole("region", { name: "Suggestion" })).toHaveTextContent("Done.");
});

// fails if: a refusal of the API is not said as the API said it, or the draft is lost with it
it.each([
  [problem(429, "rate_limited", "Wait a minute before asking for another rewrite.")],
  [problem(503, "draft_rewrite_unavailable", "The draft could not be rewritten now. Try again in a moment.")],
])("a refusal of the API is said, and the draft stays", async (reply) => {
  renderRoom({ [REWRITES]: reply });
  await screen.findByRole("textbox", { name: "Message" });
  write("a draft");

  await ask("Fix");

  expect(await screen.findByRole("alert")).toHaveTextContent(reply.body.detail);
  expect(message().value).toBe("a draft");
  expect(screen.queryByRole("region", { name: "Suggestion" })).toBeNull();
});

// fails if: an API out of reach leaves the person with no word of it
it("an API out of reach asks to try again", async () => {
  renderRoom({ [REWRITES]: new TypeError("offline") });
  await screen.findByRole("textbox", { name: "Message" });
  write("a draft");

  await ask("Fix");

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The draft could not be rewritten now. Try again in a moment.",
  );
});

// fails if: an empty draft can be sent to the model
it("with nothing written, the styles cannot be chosen", async () => {
  const api = renderRoom({});
  await screen.findByRole("textbox", { name: "Message" });

  fireEvent.pointerDown(screen.getByRole("button", { name: "Write with AI" }), { button: 0, ctrlKey: false });

  for (const item of await screen.findAllByRole("menuitem")) expect(item).toHaveAttribute("aria-disabled", "true");
  expect(api.requests).not.toContain(REWRITES);
});

// fails if: a mention the rewrite kept is no longer a mention once the suggestion is taken
it("a mention the rewrite keeps is still a mention when the message is sent", async () => {
  const api = renderRoom({
    [REWRITES]: { status: 200, body: { text: "@Maya Reis, could you check the plan?" } },
    [MESSAGES]: { status: 503, body: {} },
  });
  await screen.findByRole("textbox", { name: "Message" });
  write("@Maya Reis check plan");

  await ask("More formal");
  fireEvent.click(
    within(await screen.findByRole("region", { name: "Suggestion" })).getByRole("button", { name: "Replace" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  await waitFor(() => expect(api.requests).toContain(MESSAGES));
  const posted = PostMessageBody.parse(api.bodies.at(-1));
  expect(posted.text).toBe("@Maya Reis, could you check the plan?");
  expect(posted.mentions).toEqual([{ type: "user", id: MAYA }]);
});
