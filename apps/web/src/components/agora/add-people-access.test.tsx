import { AddRoomMemberBody, RequestAccessBody } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { applyAppStyles } from "@/testing/styles.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #309: Add people with the entry requirement of the Room (#303; design/299-room-access, access.pen): who lacks a
// Collection the Room uses is listed dimmed, with what they lack and Request access, and the race where someone loses
// access after being chosen reads as the design says.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const DIEGO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
const ELISA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b8";
const BRUNO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9";
const HUGO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3ba";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const PRODUCT = { collectionId: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Product docs" };
const SALES = { collectionId: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2", name: "Sales playbook" };
const ROOM = {
  id: ROOM_ID,
  name: "launch-plan",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [{ userId: ADA.id, name: ADA.name, role: "admin" as const }],
};

const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const CANDIDATES = `/api/rooms/${ROOM_ID}/candidates`;
const COLLECTIONS = `/api/rooms/${ROOM_ID}/collections`;
const MEMBERS = `POST /api/rooms/${ROOM_ID}/members`;
const ACCESS_REQUESTS = `POST /api/rooms/${ROOM_ID}/access-requests`;

const person = (userId: string, name: string, missing: (typeof SALES)[] = []) => ({
  userId,
  name,
  email: `${name.split(" ")[0]?.toLowerCase()}@acme.com`,
  missingCollections: missing,
});
const CANDIDATE_LIST = {
  status: 200,
  body: {
    people: [
      person(DIEGO, "Diego Rocha"),
      person(ELISA, "Elisa Prado"),
      person(BRUNO, "Bruno Lima", [SALES]),
      person(HUGO, "Hugo Martins", [PRODUCT, SALES]),
    ],
  },
};
const linked = (collection: typeof SALES) => ({
  id: collection.collectionId,
  name: collection.name,
  linkedBy: ADA.id,
  linkedAt: "2026-10-02T10:00:00.000Z",
});
const ROOM_COLLECTIONS = { status: 200, body: { collections: [linked(PRODUCT), linked(SALES)] } };
const added = (seq: number, target: { id: string; name: string }) => ({
  status: 201,
  body: {
    seq,
    eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
    type: "member.added",
    author: { type: "user", id: ADA.id },
    payload: { userId: target.id, name: target.name },
    createdAt: "2026-10-02T10:00:00.000Z",
  },
});

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch({ [EVENTS]: { status: 200, body: { events: [], lastSeq: 0 } }, ...routes });
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={fakeRealtime().realtime}
      room={roomAs(ROOM, ADA.id)}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return api;
}

async function openAddPeople() {
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  const panel = screen.getByRole("complementary", { name: "Room details" });
  fireEvent.click(within(panel).getByRole("button", { name: "Add people" }));
  const step = within(panel).getByRole("region", { name: "Add people to launch-plan" });
  await within(step).findByRole("checkbox", { name: /Diego Rocha/ });
  return step;
}

function rowOf(step: HTMLElement, name: string): HTMLElement {
  const row = within(step)
    .getByRole("checkbox", { name: new RegExp(name) })
    .closest("li");
  if (row === null) throw new Error(`No row for ${name}`);
  return row;
}

// fails if: someone who lacks a Collection of the Room can be chosen, or the row does not say which Collections they lack
it("who lacks a Collection of the Room is listed turned off, with the Collections they lack and Request access", async () => {
  renderRoom({ [CANDIDATES]: CANDIDATE_LIST, [COLLECTIONS]: ROOM_COLLECTIONS });

  const step = await openAddPeople();

  expect(
    await within(step).findByText(
      "launch-plan uses Product docs and Sales playbook. Only people with access to both can join.",
    ),
  ).toBeVisible();
  expect(within(step).getByRole("checkbox", { name: /Diego Rocha/ })).toBeEnabled();
  expect(within(step).getByRole("checkbox", { name: /Bruno Lima/ })).toBeDisabled();
  expect(within(rowOf(step, "Bruno Lima")).getByText("Missing access · Sales playbook")).toBeVisible();
  expect(within(rowOf(step, "Hugo Martins")).getByText("Missing access · Product docs, Sales playbook")).toBeVisible();
  expect(within(rowOf(step, "Diego Rocha")).queryByRole("button", { name: "Request access" })).toBeNull();
  expect(within(rowOf(step, "Bruno Lima")).getByRole("button", { name: "Request access" })).toBeEnabled();
});

// fails if: the people list omits a candidate or truncates the missing-access explanation beside its action
it("the list includes every candidate and the full missing-access explanation", async () => {
  renderRoom({ [CANDIDATES]: CANDIDATE_LIST, [COLLECTIONS]: ROOM_COLLECTIONS });
  const step = await openAddPeople();

  expect(within(step).getAllByRole("checkbox")).toHaveLength(4);
  const hugo = rowOf(step, "Hugo Martins");
  expect(within(hugo).getByRole("checkbox", { name: /Hugo Martins/ })).toBeDisabled();
  expect(within(hugo).getByRole("button", { name: "Request access" })).toBeEnabled();
  const explanation = within(hugo).getByText("Missing access · Product docs, Sales playbook");
  applyAppStyles();
  expect(explanation).toBeVisible();
  expect(getComputedStyle(explanation).whiteSpace).not.toBe("nowrap");
  expect(getComputedStyle(explanation).textOverflow).not.toBe("ellipsis");
});

// fails if: Request access does not ask the API for that person, the step does not confirm the email went out, or the
// focus falls out of the panel
it("Request access emails the Owners: the row reads Requested and the step says what happens next", async () => {
  const api = renderRoom({
    [CANDIDATES]: CANDIDATE_LIST,
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: ROOM_COLLECTIONS,
    [ACCESS_REQUESTS]: { status: 201, body: { collections: [SALES] } },
  });
  const step = await openAddPeople();

  fireEvent.click(within(rowOf(step, "Bruno Lima")).getByRole("button", { name: "Request access" }));

  expect(
    await within(step).findByText(
      "We emailed the Owners. Bruno Lima can join once they have access to Sales playbook.",
    ),
  ).toBeVisible();
  expect(within(rowOf(step, "Bruno Lima")).getByRole("button", { name: "Requested" })).toBeDisabled();
  expect(within(rowOf(step, "Bruno Lima")).queryByRole("button", { name: "Request access" })).toBeNull();
  // The button that had the focus turned off: the step's title takes it, so Esc still closes the panel.
  expect(within(step).getByRole("heading", { name: "Add people to launch-plan" })).toHaveFocus();
  expect(within(rowOf(step, "Hugo Martins")).getByRole("button", { name: "Request access" })).toBeEnabled();
  expect(
    RequestAccessBody.array()
      .parse(api.bodies)
      .map((body) => body.userId),
  ).toEqual([BRUNO]);
});

// fails if: a request whose answer was lost is sent again with a new eventId, so the Owners get the email twice
it("trying Request access again after a lost answer resends the same eventId", async () => {
  const api = renderRoom({
    [CANDIDATES]: CANDIDATE_LIST,
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: ROOM_COLLECTIONS,
    [ACCESS_REQUESTS]: [new Error("connection lost"), { status: 200, body: { collections: [SALES] } }],
  });
  const step = await openAddPeople();

  fireEvent.click(within(rowOf(step, "Bruno Lima")).getByRole("button", { name: "Request access" }));
  expect(await within(step).findByText("Could not reach Agora.")).toBeVisible();
  fireEvent.click(within(rowOf(step, "Bruno Lima")).getByRole("button", { name: "Request access" }));

  expect(await within(rowOf(step, "Bruno Lima")).findByRole("button", { name: "Requested" })).toBeDisabled();
  const [first, second] = RequestAccessBody.array().parse(api.bodies);
  expect(second?.eventId).toBe(first?.eventId);
});

// fails if: a refusal of the request is swallowed, or reads as a generic error instead of the API's reason
it("a refused request says why, and the row keeps Request access", async () => {
  renderRoom({
    [CANDIDATES]: CANDIDATE_LIST,
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: ROOM_COLLECTIONS,
    [ACCESS_REQUESTS]: {
      status: 409,
      body: {
        type: "about:blank",
        title: "Nothing to request",
        status: 409,
        code: "nothing_to_request",
        detail: "This person can already read every Collection the Room uses.",
      },
    },
  });
  const step = await openAddPeople();

  fireEvent.click(within(rowOf(step, "Bruno Lima")).getByRole("button", { name: "Request access" }));

  expect(await within(step).findByText("This person can already read every Collection the Room uses.")).toBeVisible();
  expect(within(rowOf(step, "Bruno Lima")).getByRole("button", { name: "Request access" })).toBeEnabled();
});

// fails if: past the limit of access requests the step hides why behind a generic failure (#968)
it("a request past the hourly limit says to wait", async () => {
  renderRoom({
    [CANDIDATES]: CANDIDATE_LIST,
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: ROOM_COLLECTIONS,
    [ACCESS_REQUESTS]: {
      status: 429,
      body: {
        type: "about:blank",
        title: "Too many access requests",
        status: 429,
        code: "rate_limited",
        detail: "You asked for access too many times in the last hour. Wait before asking again.",
      },
    },
  });
  const step = await openAddPeople();

  fireEvent.click(within(rowOf(step, "Bruno Lima")).getByRole("button", { name: "Request access" }));

  expect(
    await within(step).findByText("You asked for access too many times in the last hour. Wait before asking again."),
  ).toBeVisible();
});

// fails if: losing access after being chosen reads as a generic error, or the person can still be chosen and sent
it("someone who lost access after being chosen is named with the Collection, turned off, and left out of the selection", async () => {
  const api = renderRoom({
    [CANDIDATES]: CANDIDATE_LIST,
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: ROOM_COLLECTIONS,
    [MEMBERS]: [
      added(1, { id: DIEGO, name: "Diego Rocha" }),
      {
        status: 409,
        body: {
          type: "about:blank",
          title: "Missing access",
          status: 409,
          code: "missing_access",
          detail: "This person cannot read every Collection the Room uses. Ask an Owner to give them access first.",
          collections: [SALES],
        },
      },
    ],
  });
  const step = await openAddPeople();
  fireEvent.click(within(step).getByRole("checkbox", { name: /Diego Rocha/ }));
  fireEvent.click(within(step).getByRole("checkbox", { name: /Elisa Prado/ }));

  fireEvent.click(within(step).getByRole("button", { name: "Add 2 members" }));

  expect(
    await within(step).findByText("Elisa Prado lost access to Sales playbook, so they weren't added."),
  ).toBeVisible();
  expect(within(step).getByRole("checkbox", { name: /Elisa Prado/ })).toBeDisabled();
  expect(within(step).getByRole("checkbox", { name: /Elisa Prado/ })).not.toBeChecked();
  expect(within(rowOf(step, "Elisa Prado")).getByText("Missing access · Sales playbook")).toBeVisible();
  expect(within(rowOf(step, "Elisa Prado")).getByRole("button", { name: "Request access" })).toBeEnabled();
  expect(within(step).getByRole("button", { name: "Add members" })).toBeDisabled();
  await waitFor(() =>
    expect(
      AddRoomMemberBody.array()
        .parse(api.bodies)
        .map((body) => body.userId),
    ).toEqual([DIEGO, ELISA]),
  );
});

// fails if: a Room without Collections still states a requirement nobody has to meet
it("a Room without Collections states no requirement, and everyone can be chosen", async () => {
  renderRoom({
    [CANDIDATES]: { status: 200, body: { people: [person(DIEGO, "Diego Rocha")] } },
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
  });

  const step = await openAddPeople();

  await waitFor(() => expect(within(step).queryByText(/Only people with access/)).toBeNull());
  expect(within(step).getByRole("checkbox", { name: /Diego Rocha/ })).toBeEnabled();
});
