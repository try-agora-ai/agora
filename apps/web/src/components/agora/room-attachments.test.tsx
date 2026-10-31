import { PostMessageBody } from "@agora/contracts";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #709 (c): a file attached in the Room goes to the API before the message, and the message names it.

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const PLAN = { id: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1", name: "Plan.md", kind: "md", sizeBytes: 6 };

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    ...routes,
  });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={roomAs(
        {
          id: ROOM_ID,
          name: "Product launch",
          createdAt: "2026-10-02T10:00:00.000Z",
          members: [{ userId: ADA.id, name: ADA.name, role: "admin" }],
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

const choose = (file: File) =>
  fireEvent.change(screen.getByLabelText("Choose files to attach"), { target: { files: [file] } });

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
