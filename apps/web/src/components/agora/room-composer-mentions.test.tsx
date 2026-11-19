import { PostMessageBody } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const MAYA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const OTHER_MAYA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
const OLGA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const NOVA = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const OLD = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";

const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const MESSAGES = `POST /api/rooms/${ROOM_ID}/messages`;
const EMPTY = { status: 200, body: { events: [], lastSeq: 0 } };

type Person = { userId: string; name: string; role: "admin" | "member"; status?: "active" | "suspended" };
type RoomAgent = { agentId: string; name: string; archived: boolean };
const DEFAULT_PEOPLE: Person[] = [
  { userId: ADA.id, name: ADA.name, role: "admin" },
  { userId: MAYA, name: "Maya Reis", role: "member" },
];
const DEFAULT_AGENTS: RoomAgent[] = [
  { agentId: ATLAS, name: "Atlas", archived: false },
  { agentId: NOVA, name: "Nova", archived: false },
  { agentId: OLD, name: "Oldie", archived: true },
];

/** The message the API stored for a body it received: the same text and mentions, at `seq`. */
const storedFrom = (seq: number, body: { eventId: string; text: string }) => ({
  status: 201,
  body: {
    seq,
    eventId: body.eventId,
    type: "message.posted",
    author: { type: "user", id: ADA.id },
    payload: { text: body.text },
    createdAt: "2026-10-02T10:00:00.000Z",
  },
});

function renderRoom(
  routes: Parameters<typeof fakeApiFetch>[0] = {},
  { people = DEFAULT_PEOPLE, agents = DEFAULT_AGENTS }: { people?: Person[]; agents?: RoomAgent[] } = {},
) {
  const api = fakeApiFetch({ [EVENTS]: EMPTY, ...routes });
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={roomAs(
        { id: ROOM_ID, name: "Product launch", createdAt: "2026-10-02T10:00:00.000Z", members: people, agents },
        ADA.id,
      )}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return { ...api, live, sent: () => PostMessageBody.array().parse(api.bodies) };
}

const composer = () => screen.getByRole("textbox", { name: "Message" });
const type = (text: string) => fireEvent.change(composer(), { target: { value: text } });
const press = (key: string) => fireEvent.keyDown(composer(), { key });
const list = () => screen.getByRole("listbox", { name: "Mention" });
const options = () =>
  within(screen.getByRole("listbox", { name: "Mention" }))
    .getAllByRole("option")
    .map((option) => option.textContent);
/** The pieces of the draft the composer shows as mentions. */
const highlighted = () =>
  Array.from(document.querySelectorAll("[data-draft-mention]")).map((element) => element.textContent);

// fails if: @ does not open the list, offers an agent outside the Room or archived, or puts people before agents
it("typing @ lists the Room's agents, not archived, then its people; an agent outside the Room is not there", async () => {
  renderRoom();
  await screen.findByRole("textbox", { name: "Message" });

  type("@");

  expect(options()).toEqual(["ATAtlasAgent", "NONovaAgent", "ALAda Lovelace", "MRMaya Reis"]);
  type("@a");
  expect(options()).toEqual(["ATAtlasAgent", "ALAda Lovelace"]);
  type("@zz");
  expect(within(list()).getByText("No matching agents.")).toBeVisible();
});

// fails if: an agent in the list wears the face of a person, or a person the agent's (#88: People / Avatar)
it("in the list each agent shows the agent avatar and each person the person avatar", async () => {
  renderRoom();
  await screen.findByRole("textbox", { name: "Message" });

  type("@");

  const kinds = within(list())
    .getAllByRole("option")
    .map((option) => option.querySelector("[data-slot=avatar]")?.getAttribute("data-kind"));
  expect(kinds).toEqual(["agent", "agent", "person", "person"]);
});

// fails if: a Room without agents shows nothing about it, or the list misses the way to the members
it("without agents in the Room the list says so, and View Room members opens the panel", async () => {
  renderRoom({}, { agents: [] });
  await screen.findByRole("textbox", { name: "Message" });

  fireEvent.click(screen.getByRole("button", { name: "Mention someone" }));

  expect(composer()).toHaveValue("@");
  expect(within(list()).getByText("No agents in this Room yet.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "View Room members" }));
  expect(screen.getByRole("complementary", { name: "Room details" })).toBeVisible();
});

// fails if: choosing from the list leaves loose text, or the message is sent without the ids chosen
it("Enter on the list inserts the mention, and two agents chosen are sent as two mentions", async () => {
  const api = renderRoom({ [MESSAGES]: { status: 503, body: {} } });
  await screen.findByRole("textbox", { name: "Message" });

  type("@at");
  press("Enter");
  expect(composer()).toHaveValue("@Atlas ");
  expect(highlighted()).toEqual(["@Atlas"]);
  type("@Atlas and @n");
  press("ArrowDown");
  press("ArrowUp");
  press("Enter");
  expect(composer()).toHaveValue("@Atlas and @Nova ");
  type("@Atlas and @Nova sum it up");
  press("Enter");

  await waitFor(() => expect(api.sent()).toHaveLength(1));
  expect(api.sent()[0]).toMatchObject({
    text: "@Atlas and @Nova sum it up",
    mentions: [
      { type: "agent", id: ATLAS },
      { type: "agent", id: NOVA },
    ],
    mentionSpans: [
      { start: 0, end: 6, type: "agent", id: ATLAS },
      { start: 11, end: 16, type: "agent", id: NOVA },
    ],
  });
});

// fails if: an exact name written by hand is not highlighted before sending, or is not sent as a mention
it.each([
  ["@atlas sum it up", "@atlas", { type: "agent", id: ATLAS }],
  ["@Maya Reis, look", "@Maya Reis", { type: "user", id: MAYA }],
])("%j written by hand is highlighted and sent as a mention", async (text, part, mention) => {
  const api = renderRoom({ [MESSAGES]: { status: 503, body: {} } });
  await screen.findByRole("textbox", { name: "Message" });

  type(text);
  press("Escape");
  expect(highlighted()).toEqual([part]);
  press("Enter");

  await waitFor(() => expect(api.sent()).toHaveLength(1));
  expect(api.sent()[0]?.mentions).toEqual([mention]);
});

// fails if: a partial name, a name of someone outside the Room, an archived agent or an ambiguous name is mentioned,
// or keeps the message from being sent
it.each([
  ["@Atl sum it up", DEFAULT_PEOPLE],
  ["@Scout sum it up", DEFAULT_PEOPLE],
  ["@Oldie sum it up", DEFAULT_PEOPLE],
  ["@Maya Reis look", [...DEFAULT_PEOPLE, { userId: OTHER_MAYA, name: "Maya Reis", role: "member" as const }]],
])("%j stays text and is sent without mentions", async (text, people) => {
  const api = renderRoom({ [MESSAGES]: { status: 503, body: {} } }, { people });
  await screen.findByRole("textbox", { name: "Message" });

  type(text);
  expect(highlighted()).toEqual([]);
  press("Escape");
  press("Enter");

  await waitFor(() => expect(api.sent()).toHaveLength(1));
  expect(api.sent()[0]).toMatchObject({ text, mentions: [] });
});

// fails if: a refused mention loses the draft, or the person is not told which mention was refused
it("a mention the API refuses keeps the draft with its mention and says which one", async () => {
  const refusal = {
    status: 409,
    body: {
      type: "about:blank",
      title: "Mention not available",
      status: 409,
      code: "mention_not_available",
      detail: "This agent is no longer in the Room, or was archived.",
      mention: { type: "agent", id: ATLAS },
    },
  };
  const api = renderRoom({ [MESSAGES]: refusal });
  await screen.findByRole("textbox", { name: "Message" });

  type("@at");
  press("Enter");
  type("@Atlas sum it up");
  press("Enter");

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Atlas is no longer available in this Room. Remove the mention to send.",
  );
  expect(composer()).toHaveValue("@Atlas sum it up");
  expect(highlighted()).toEqual(["@Atlas"]);
  expect(api.sent()).toHaveLength(1);
});

// fails if: the refusal of an agent's mention does not lead to the Room's agents, where the person sees who is left
// (#435)
it("the refusal of an agent's mention offers View Room agents, which opens Room settings at Agents", async () => {
  renderRoom({
    [MESSAGES]: {
      status: 409,
      body: {
        type: "about:blank",
        title: "Mention not available",
        status: 409,
        code: "mention_not_available",
        detail: "This agent is no longer in the Room, or was archived.",
        mention: { type: "agent", id: ATLAS },
      },
    },
  });
  await screen.findByRole("textbox", { name: "Message" });
  type("@at");
  press("Enter");
  type("@Atlas sum it up");
  press("Enter");

  const alert = await screen.findByRole("alert");
  fireEvent.click(within(alert).getByRole("button", { name: "View Room agents" }));

  const panel = await screen.findByRole("complementary", { name: "Room details" });
  expect(within(panel).getByRole("button", { name: "Agents" })).toHaveAttribute("aria-current", "location");
  expect(composer()).toHaveValue("@Atlas sum it up");
});

// fails if: deleting one character of a chosen mention leaves a broken piece of it
it("deleting a character of a chosen mention removes it whole", async () => {
  renderRoom({ [MESSAGES]: storedFrom(1, { eventId: "", text: "" }) });
  await screen.findByRole("textbox", { name: "Message" });

  type("hi @at");
  press("Enter");
  type("hi @Atla ");

  expect(composer()).toHaveValue("hi  ");
  expect(highlighted()).toEqual([]);
});

// fails if: an ambiguous name leaves no way to mention one of the two people
it("with two people of the same name, the list still offers both to choose from", async () => {
  renderRoom({}, { people: [...DEFAULT_PEOPLE, { userId: OTHER_MAYA, name: "Maya Reis", role: "member" }] });
  await screen.findByRole("textbox", { name: "Message" });

  type("@Maya Reis");

  expect(highlighted()).toEqual([]);
  expect(options()).toEqual(["MRMaya Reis", "MRMaya Reis"]);
});

// fails if: an Owner taken out of the Room, who keeps reading it (#21), is still offered in the list or mentioned by
// their name written by hand
it("an Owner removed from the Room, who keeps reading it, leaves the list and their name stays text", async () => {
  const api = renderRoom(
    { [MESSAGES]: { status: 503, body: {} } },
    { people: [...DEFAULT_PEOPLE, { userId: OLGA, name: "Olga Prado", role: "member" }], agents: [] },
  );
  await screen.findByRole("textbox", { name: "Message" });
  type("@o");
  expect(options()).toEqual(["OPOlga Prado"]);
  type("");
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
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
          type: "member.removed",
          author: { type: "user", id: ADA.id },
          payload: { userId: OLGA, name: "Olga Prado" },
          createdAt: "2026-10-02T10:00:00.000Z",
        },
      },
      "1",
    ),
  );
  await screen.findByText("Ada Lovelace removed Olga Prado");

  type("@");
  expect(options()).toEqual(["ALAda Lovelace", "MRMaya Reis"]);
  type("@Olga Prado look");
  expect(highlighted()).toEqual([]);
  press("Escape");
  press("Enter");

  await waitFor(() => expect(api.sent()).toHaveLength(1));
  expect(api.sent()[0]).toMatchObject({ text: "@Olga Prado look", mentions: [] });
});

// fails if: a member suspended in the Room is offered as a mention, which the API refuses (#3, E5)
it("a member suspended in the Room is not offered in the list", async () => {
  renderRoom(
    {},
    { people: [...DEFAULT_PEOPLE, { userId: OLGA, name: "Olga Prado", role: "member", status: "suspended" }] },
  );
  await screen.findByRole("textbox", { name: "Message" });

  type("@");

  expect(options()).toEqual(["ATAtlasAgent", "NONovaAgent", "ALAda Lovelace", "MRMaya Reis"]);
});
