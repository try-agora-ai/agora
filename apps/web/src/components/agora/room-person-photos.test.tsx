import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { portraitImages } from "@/testing/portrait-images.ts";
import { ROOM_A, USER } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// ADR-0137 (#1203): in a Room, a person's provider photo is where their initials were: beside their message, in People
// and before the other person's name in a direct message's header.

const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const PHOTO = `/api/people/${BEA}/photo?v=7`;

function renderRoom(extra: { direct?: { name: string; photo: { userId: string; version: string | null } } } = {}) {
  portraitImages();
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_A.id}/events`]: {
      status: 200,
      body: {
        events: [
          {
            seq: 1,
            eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
            createdAt: "2026-10-02T10:00:00.000Z",
            type: "message.posted",
            author: { type: "user", id: BEA },
            payload: { text: "Ready for review." },
          },
        ],
        lastSeq: 1,
      },
    },
  });
  render(
    <RoomView
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={{
        ...ROOM_A,
        name: extra.direct ? "" : ROOM_A.name,
        members: [
          { userId: USER.id, name: USER.name, photoVersion: null, role: "admin" },
          { userId: BEA, name: "Bea Souza", photoVersion: "7", role: "member" },
        ],
      }}
      workspaceName="Acme"
      user={USER}
      navigate={() => undefined}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      failureText={() => "Unavailable"}
      direct={extra.direct}
    />,
  );
}

// fails if: a person's message keeps their initials though they have a photo
it("a person's message shows their photo beside it", async () => {
  renderRoom();

  const message = (await screen.findByText("Ready for review.")).closest("article");
  if (!message) throw new Error("The message has no article");
  expect(await within(message).findByRole("presentation")).toHaveAttribute("src", PHOTO);
});

// fails if: People in Room details shows initials for a member with a photo, or a photo for one without
it("People shows each member's photo, and the initials without one", async () => {
  window.history.replaceState(null, "", "/?panel=settings&section=people");
  renderRoom();

  const bea = await screen.findByRole("listitem", { name: "Bea Souza" });
  expect(await within(bea).findByRole("presentation")).toHaveAttribute("src", PHOTO);
  const self = screen.getByRole("listitem", { name: `${USER.name} (you)` });
  expect(within(self).queryByRole("presentation")).toBeNull();
  expect(within(self).getByText("AL")).toBeInTheDocument();
});

// fails if: a direct message's header names the other person without their photo
it("a direct message's header shows the other person's photo before their name", async () => {
  renderRoom({ direct: { name: "Bea Souza", photo: { userId: BEA, version: "7" } } });

  const heading = await screen.findByRole("heading", { name: "Bea Souza" });
  expect(await within(heading).findByRole("presentation")).toHaveAttribute("src", PHOTO);
});

// fails if: a direct message's header with someone without a photo shows no face, instead of their initials
it("a direct message's header shows the other person's initials without a photo", async () => {
  renderRoom({ direct: { name: "Bea Souza", photo: { userId: BEA, version: null } } });

  const heading = await screen.findByRole("heading", { name: "Bea Souza" });
  expect(within(heading).getByText("BS")).toBeInTheDocument();
  expect(within(heading).queryByRole("presentation")).toBeNull();
});

// fails if: a person who joins with the Room open shows their initials beside their message until the Room is reopened
it("a person who joins with the Room open shows their photo, read once from the Room", async () => {
  portraitImages();
  const at = (seq: number) => ({
    seq,
    eventId: `0199e5c2-7f3a-7b4c-8d5e-${String(seq).padStart(12, "0")}`,
    createdAt: "2026-10-02T10:00:00.000Z",
  });
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_A.id}/events`]: {
      status: 200,
      body: {
        events: [
          {
            ...at(1),
            type: "member.added",
            author: { type: "user", id: USER.id },
            payload: { userId: BEA, name: "Bea Souza" },
          },
          {
            ...at(2),
            type: "message.posted",
            author: { type: "user", id: BEA },
            payload: { text: "Glad to be here." },
          },
        ],
        lastSeq: 2,
      },
    },
    [`/api/rooms/${ROOM_A.id}`]: {
      status: 200,
      body: {
        ...ROOM_A,
        members: [
          { userId: USER.id, name: USER.name, photoVersion: null, role: "admin", status: "active" },
          { userId: BEA, name: "Bea Souza", photoVersion: "7", role: "member", status: "active" },
        ],
      },
    },
  });
  render(
    <RoomView
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={{ ...ROOM_A, members: [{ userId: USER.id, name: USER.name, photoVersion: null, role: "admin" }] }}
      workspaceName="Acme"
      user={USER}
      navigate={() => undefined}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      failureText={() => "Unavailable"}
    />,
  );

  const message = (await screen.findByText("Glad to be here.")).closest("article");
  if (!message) throw new Error("The message has no article");
  expect(await within(message).findByRole("presentation")).toHaveAttribute("src", PHOTO);
});
