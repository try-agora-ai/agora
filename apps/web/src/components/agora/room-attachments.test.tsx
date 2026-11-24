import { PostMessageBody } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #709 (c): a file attached in the Room goes to the API before the message, and the message names it.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const MAYA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const PLAN = { id: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1", name: "Plan.md", kind: "md", sizeBytes: 6 };

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], onSignedOut: () => void = () => undefined) {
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
      onSignedOut={onSignedOut}
      onRemoved={() => undefined}
    />,
  );
  return { ...api, live };
}

const choose = (file: File) => fireEvent.change(screen.getByLabelText("Attach files"), { target: { files: [file] } });

// fails if: the file is not sent to the Room's attachments, or the message does not name the file the API kept
it("a file attached in the Room is sent first, and the message names it", async () => {
  const api = renderRoom({
    [`POST /api/rooms/${ROOM_ID}/attachments`]: { status: 201, body: PLAN },
    [`POST /api/rooms/${ROOM_ID}/messages`]: { status: 503, body: {} },
  });
  await screen.findByRole("textbox", { name: "Message" });

  choose(new File(["# Plan"], "Plan.md"));
  await waitFor(() => expect(screen.getByRole("listitem")).toHaveAttribute("aria-busy", "false"));
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "See the plan" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));

  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${ROOM_ID}/messages`));
  const posted = PostMessageBody.parse(api.bodies.at(-1));
  expect(posted.attachments).toEqual([PLAN.id]);
  expect(api.requests.indexOf(`POST /api/rooms/${ROOM_ID}/attachments`)).toBeLessThan(
    api.requests.indexOf(`POST /api/rooms/${ROOM_ID}/messages`),
  );
  expect(await screen.findByRole("link", { name: "Plan.md" })).toHaveAttribute(
    "href",
    `/api/rooms/${ROOM_ID}/attachments/${PLAN.id}`,
  );
});

// fails if: the API's refusal of a file is not said in the composer
it("a file the API refuses says why, as the API said it", async () => {
  renderRoom({
    [`POST /api/rooms/${ROOM_ID}/attachments`]: {
      status: 413,
      body: {
        type: "about:blank",
        status: 413,
        code: "payload_too_large",
        title: "Too large",
        detail: "file: Send a file of at most 10 MB.",
      },
    },
  });
  await screen.findByRole("textbox", { name: "Message" });

  choose(new File(["x"], "Plan.md"));

  expect(await screen.findByRole("alert")).toHaveTextContent("Plan.md was not attached. Send a file of at most 10 MB.");
});

// fails if: a file past the plan's storage limit is not said in the composer with the API's words (ADR-0159, #1350)
it("a file past the plan's storage limit says so in the composer", async () => {
  renderRoom({
    [`POST /api/rooms/${ROOM_ID}/attachments`]: {
      status: 402,
      body: {
        type: "about:blank",
        status: 402,
        code: "storage_limit_reached",
        title: "Storage limit reached",
        detail:
          "file: This workspace reached its plan's storage limit. Remove files or upgrade the plan to upload more.",
      },
    },
  });
  await screen.findByRole("textbox", { name: "Message" });

  choose(new File(["x"], "Plan.md"));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Plan.md was not attached. This workspace reached its plan's storage limit. Remove files or upgrade the plan to upload more.",
  );
});

const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const MESSAGES = `POST /api/rooms/${ROOM_ID}/messages`;
const ATTACHMENTS = `POST /api/rooms/${ROOM_ID}/attachments`;
const send = (text: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
};

// fails if: a file that did not reach the API is not said, or a lost session does not sign the person out
it("a file that does not reach the API asks to try again, and a lost session signs out", async () => {
  const onSignedOut = vi.fn();
  renderRoom(
    {
      [ATTACHMENTS]: [
        new TypeError("offline"),
        { status: 401, body: { type: "about:blank", status: 401, code: "unauthenticated", title: "Sign in" } },
      ],
    },
    onSignedOut,
  );
  await screen.findByRole("textbox", { name: "Message" });

  choose(new File(["x"], "Plan.md"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Plan.md was not attached. Try again in a moment.");
  expect(onSignedOut).not.toHaveBeenCalled();
  choose(new File(["x"], "Notes.md"));

  await waitFor(() => expect(onSignedOut).toHaveBeenCalledOnce());
});

// fails if: a message the API refuses comes back without its files
it("a message the API refuses comes back to the composer with its files", async () => {
  renderRoom({
    [ATTACHMENTS]: { status: 201, body: PLAN },
    [MESSAGES]: {
      status: 400,
      body: {
        type: "about:blank",
        status: 400,
        code: "validation_failed",
        title: "Invalid",
        detail: "text: Too long.",
      },
    },
  });
  await screen.findByRole("textbox", { name: "Message" });
  choose(new File(["# Plan"], "Plan.md"));
  await waitFor(() => expect(screen.getByRole("listitem")).toHaveAttribute("aria-busy", "false"));

  send("See the plan");

  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("See the plan"));
  expect(await screen.findByRole("list", { name: "Attachments" })).toHaveTextContent("Plan.md");
});

// fails if: a message without files or mentions is sent with empty lists, or a message of the log without files breaks
it("a message without files is sent and shown without any", async () => {
  const api = renderRoom({
    [EVENTS]: {
      status: 200,
      body: {
        events: [
          {
            seq: 1,
            eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
            type: "message.posted",
            author: { type: "user", id: ADA.id },
            payload: { text: "Earlier" },
            createdAt: "2026-10-02T10:00:00.000Z",
          },
        ],
        lastSeq: 1,
      },
    },
    [MESSAGES]: { status: 503, body: {} },
  });
  expect(await screen.findByText("Earlier")).toBeInTheDocument();

  send("plain");

  await waitFor(() => expect(api.requests).toContain(MESSAGES));
  expect(Object.keys(Object(api.bodies.at(-1))).sort()).toEqual(["eventId", "text"]);
  expect(screen.queryByRole("list", { name: "Attachments" })).not.toBeInTheDocument();
});

// fails if: a message refused without files or mentions breaks the composer instead of coming back
it("a plain message the API refuses comes back to the composer", async () => {
  renderRoom({
    [MESSAGES]: {
      status: 400,
      body: {
        type: "about:blank",
        status: 400,
        code: "validation_failed",
        title: "Invalid",
        detail: "text: Too long.",
      },
    },
  });
  await screen.findByRole("textbox", { name: "Message" });

  send("plain");

  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("plain"));
  // The files given back reach the composer by an effect after the text: let it run before looking.
  await act(async () => undefined);
  expect(screen.queryByRole("list", { name: "Attachments" })).not.toBeInTheDocument();
});

// fails if: a message with a mention and no file is sent without its mention
it("a message with a mention and no file is sent with the mention only", async () => {
  const api = renderRoom({ [MESSAGES]: { status: 503, body: {} } });
  await screen.findByRole("textbox", { name: "Message" });

  send("@Maya Reis hi");

  await waitFor(() => expect(api.requests).toContain(MESSAGES));
  const body = Object(api.bodies.at(-1));
  expect([body.mentions, "attachments" in body]).toEqual([[{ type: "user", id: MAYA }], false]);
});

// fails if: a refusal that arrives once the composer is gone (the person was suspended meanwhile) breaks the Room
it("a refusal after the person was suspended leaves the Room read-only, without its composer", async () => {
  let refuse: (reply: { status: number; body: unknown }) => void = () => undefined;
  const api = renderRoom({
    [ATTACHMENTS]: { status: 201, body: PLAN },
    [MESSAGES]: new Promise((resolve) => {
      refuse = resolve;
    }),
  });
  await screen.findByRole("textbox", { name: "Message" });
  choose(new File(["# Plan"], "Plan.md"));
  await waitFor(() => expect(screen.getByRole("listitem")).toHaveAttribute("aria-busy", "false"));
  send("See the plan");
  await waitFor(() => expect(api.requests).toContain(MESSAGES));
  await waitFor(() => expect(api.live.opened.length).toBeGreaterThan(0));
  const source = api.live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  act(() =>
    source.emit(
      "room.event",
      {
        roomId: ROOM_ID,
        event: {
          seq: 1,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000009",
          type: "member.suspended",
          author: { type: "user", id: MAYA },
          payload: { userId: ADA.id, name: ADA.name, collections: [] },
          createdAt: "2026-10-02T10:00:00.000Z",
        },
      },
      "1",
    ),
  );
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Message" })).not.toBeInTheDocument());

  await act(async () =>
    refuse({
      status: 400,
      body: {
        type: "about:blank",
        status: 400,
        code: "validation_failed",
        title: "Invalid",
        detail: "text: Too long.",
      },
    }),
  );

  expect(screen.queryByRole("textbox", { name: "Message" })).not.toBeInTheDocument();
  expect(screen.queryByRole("list", { name: "Attachments" })).not.toBeInTheDocument();
});
