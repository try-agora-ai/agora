import { RoomArchiveBody } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { ADMIN_FLAGS } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// Archiving a Room (#441): an admin archives it in Room settings, everyone with it open sees it read-only, with the
// "Archived" band in place of the composer, and an admin restores it there. Nothing being written is lost.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
  name: "Bea Souza",
  email: "bea@example.com",
  photoVersion: null,
};
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "Launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA.id, name: BEA.name, role: "member" as const },
  ],
};
/** What the API answers an active admin of the Room with, archived or not (#439). */
const AS_ADMIN = { ...ROOM, ...ADMIN_FLAGS, canArchive: true, canRestore: true };

const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const ARCHIVE = `POST /api/rooms/${ROOM_ID}/archive`;
const RESTORE = `POST /api/rooms/${ROOM_ID}/restore`;
const MESSAGES = `POST /api/rooms/${ROOM_ID}/messages`;
const EMPTY = { status: 200, body: { events: [], lastSeq: 0 } };
const COLLECTIONS = `/api/rooms/${ROOM_ID}/collections`;
const change = (seq: number, type: "room.archived" | "room.restored", payload: object = {}) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type,
  author: { type: "user", id: ADA.id },
  payload,
  createdAt: "2026-10-02T10:00:00.000Z",
});
const refused = (status: number, code: string, detail: string) => ({
  status,
  body: { type: "about:blank", title: "Refused", status, code, detail },
});
const DESCRIPTION =
  "Launch becomes read-only and moves to Archived for everyone in it. Queued runs, runs in progress and pending approvals are canceled. An admin can restore it, and nothing is deleted.";

function renderRoom(
  routes: Parameters<typeof fakeApiFetch>[0],
  user: typeof ADA,
  room: typeof ROOM & {
    archived?: boolean;
    canArchive?: boolean;
    canRestore?: boolean;
    agents?: Array<{ agentId: string; name: string; archived: boolean }>;
  } = ROOM,
  { listening = true } = {},
) {
  const api = fakeApiFetch({ [COLLECTIONS]: { status: 200, body: { collections: [] } }, ...routes });
  const live = fakeRealtime();
  const heard: Array<[boolean, string]> = [];
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={room}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onArchived={listening ? (archived, name) => heard.push([archived, name]) : undefined}
    />,
  );
  return { ...api, live, heard };
}

async function openSettings() {
  fireEvent.click(await screen.findByRole("button", { name: "Launch" }));
  const panel = await screen.findByRole("complementary", { name: "Room details" });
  fireEvent.click(within(panel).getByRole("button", { name: "Settings" }));
  return panel;
}

/** Opens the confirmation of "Archive Room" from Room settings. */
async function askToArchive() {
  fireEvent.click(within(await openSettings()).getByRole("button", { name: "Archive Room" }));
  return screen.findByRole("alertdialog", { name: "Archive Launch?" });
}

/** Opens the stream of the Room, once. */
async function stream(live: ReturnType<typeof fakeRealtime>) {
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  return source;
}

/** Brings `event` through the open stream, as another tab's change would. */
function arrives(source: Awaited<ReturnType<typeof stream>>, event: ReturnType<typeof change>) {
  act(() => source.emit("room.event", { roomId: ROOM_ID, event }, String(event.seq)));
}

const band = () => screen.getByRole("region", { name: "Archived" });
const composer = () => screen.findByRole("textbox", { name: "Message" });
const unsent = () => screen.queryByRole("textbox", { name: "Your unsent message" });

// fails if: an admin cannot archive from Room settings, the request goes unconfirmed, the confirmation does not say
// what happens or that it is on its way, or the Room keeps its composer and the list does not hear it
it("an admin archives the Room in Room settings after confirming, and it turns read-only", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = renderRoom({ [EVENTS]: EMPTY, [ARCHIVE]: held.promise }, ADA, AS_ADMIN);

  const dialog = await askToArchive();
  expect(dialog).toHaveAccessibleDescription(DESCRIPTION);
  expect(api.bodies).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
  expect(await within(dialog).findByText("Archiving Launch…")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Archiving…" })).toBeDisabled();
  held.resolve({ status: 201, body: change(1, "room.archived", { cancelled: { runs: 1, approvals: 0 } }) });

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(band()).toHaveTextContent("Archived·This Room is read-only. Nothing in it was deleted.Restore Room");
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(unsent()).toBeNull();
  expect(screen.getByRole("note")).toHaveTextContent("Ada Lovelace archived the Room · 1 run canceled");
  expect(RoomArchiveBody.array().parse(api.bodies)).toHaveLength(1);
  expect(api.heard).toEqual([[true, "Launch"]]);
});

// fails if: a refusal closes the confirmation or archives the Room on screen, or its reason outlives the confirmation
// opened again
it("a refused archive keeps the confirmation with the reason, gone once it opens again", async () => {
  const reason = "The workspace's default Room can't be archived.";
  renderRoom({ [EVENTS]: EMPTY, [ARCHIVE]: refused(409, "default_room_not_archivable", reason) }, ADA, AS_ADMIN);

  let dialog = await askToArchive();
  fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
  expect(await within(dialog).findByText(reason)).toBeVisible();
  expect(screen.queryByRole("region", { name: "Archived", hidden: true })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  // Room settings stays open behind the confirmation.
  fireEvent.click(
    within(screen.getByRole("complementary", { name: "Room details" })).getByRole("button", { name: "Archive Room" }),
  );
  dialog = await screen.findByRole("alertdialog", { name: "Archive Launch?" });
  expect(within(dialog).queryByText(reason)).toBeNull();
});

// fails if: a failed attempt's reason stays while the next one is on its way
it("trying the archive again clears the reason of the failed attempt while it is on its way", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  renderRoom({ [EVENTS]: EMPTY, [ARCHIVE]: [new Error("offline"), held.promise] }, ADA, AS_ADMIN);

  const dialog = await askToArchive();
  fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
  expect(await within(dialog).findByText("Could not reach Agora.")).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));

  expect(await within(dialog).findByText("Archiving Launch…")).toBeVisible();
  expect(within(dialog).queryByText("Could not reach Agora.")).toBeNull();
});

// fails if: a person the API does not let archive (a member, anyone in the General Room, or an answer without the
// flag) is offered it, or the section loses its name
it("whoever the API does not let archive is not offered Archive Room", async () => {
  renderRoom({ [EVENTS]: EMPTY }, ADA, { ...ROOM, ...ADMIN_FLAGS });

  const panel = await openSettings();

  expect(within(panel).getByRole("heading", { name: "Leave and archive" })).toBeVisible();
  expect(within(panel).getByRole("region", { name: "Leave and archive" })).toBeVisible();
  expect(within(panel).getByRole("button", { name: "Rename Room" })).toBeVisible();
  expect(within(panel).queryByRole("button", { name: "Archive Room" })).toBeNull();
  expect(within(panel).queryByRole("button", { name: "Join Room" })).toBeNull();
});

// fails if: the panel of an archived Room offers to archive it again, or does not say where it is restored
it("Room settings of an archived Room says it is archived, without Archive Room", async () => {
  renderRoom({ [EVENTS]: EMPTY }, ADA, { ...AS_ADMIN, archived: true });

  const panel = await openSettings();

  expect(panel).toHaveTextContent(
    "This Room is archived. Everyone in it reads it, and nobody writes; an admin restores it from the bar under the conversation.",
  );
  expect(within(panel).queryByRole("button", { name: "Archive Room" })).toBeNull();
});

// fails if: a member with the Room open does not see an archive made by an admin, loses what they were writing, is
// offered the restore, or stops telling the others they type
it("an archive by an admin reaches a member with the Room open, keeps what they were writing, without Restore", async () => {
  const { live, heard } = renderRoom({ [EVENTS]: EMPTY }, BEA);
  const source = await stream(live);
  fireEvent.change(await composer(), { target: { value: "half a thought" } });
  expect(live.typing).toContainEqual({ roomId: ROOM_ID, typing: true });

  arrives(source, change(1, "room.archived"));

  expect(await screen.findByRole("textbox", { name: "Your unsent message" })).toHaveValue("half a thought");
  expect(within(band()).queryByRole("button", { name: "Restore Room" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(heard).toEqual([[true, "Launch"]]);
  // The others stop seeing them type.
  expect(live.typing.at(-1)).toEqual({ roomId: ROOM_ID, typing: false });
});

// fails if: blanks are kept as a message, or a text kept once comes back on the next archive
it("only words are kept, and once: a later archive keeps nothing the person did not write again", async () => {
  const { live } = renderRoom({ [EVENTS]: EMPTY }, BEA, ROOM, { listening: false });
  const source = await stream(live);
  fireEvent.change(await composer(), { target: { value: "   " } });
  arrives(source, change(1, "room.archived"));
  expect(await screen.findByRole("region", { name: "Archived" })).toBeVisible();
  expect(unsent()).toBeNull();

  arrives(source, change(2, "room.restored"));
  fireEvent.change(await composer(), { target: { value: "half a thought" } });
  arrives(source, change(3, "room.archived"));
  expect(await screen.findByRole("textbox", { name: "Your unsent message" })).toHaveValue("half a thought");
  arrives(source, change(4, "room.restored"));
  await composer();
  arrives(source, change(5, "room.archived"));

  expect(await screen.findByRole("region", { name: "Archived" })).toBeVisible();
  expect(unsent()).toBeNull();
});

// fails if: a message refused because the Room was archived goes back to the composer, is lost, or replaces what the
// person was writing when the archive reached them
it("a message refused because the Room was archived is kept with what was being written", async () => {
  const { live } = renderRoom(
    {
      [EVENTS]: EMPTY,
      [MESSAGES]: refused(409, "room_archived", "This Room is archived. An admin of the Room can restore it."),
    },
    BEA,
  );
  const source = await stream(live);
  const box = await composer();
  fireEvent.change(box, { target: { value: "ship it" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(screen.queryByText("ship it")).toBeNull());
  expect(await composer()).toHaveValue("");
  fireEvent.change(await composer(), { target: { value: "half a thought" } });

  arrives(source, change(1, "room.archived"));

  // The band holds the refused message first; what was being written joins it.
  await waitFor(() => expect(unsent()).toHaveValue("ship it\n\nhalf a thought"));
});

// fails if: an admin cannot restore from the band, does not see it on its way, or the composer does not come back
it("an admin restores the archived Room from the band, and the composer comes back", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = renderRoom({ [EVENTS]: EMPTY, [RESTORE]: held.promise }, ADA, { ...AS_ADMIN, archived: true });

  fireEvent.click(
    await within(await screen.findByRole("region", { name: "Archived" })).findByRole("button", {
      name: "Restore Room",
    }),
  );
  expect(await within(band()).findByRole("button", { name: "Restoring…" })).toBeDisabled();
  held.resolve({ status: 201, body: change(1, "room.restored") });

  expect(await composer()).toBeVisible();
  expect(screen.queryByRole("region", { name: "Archived" })).toBeNull();
  expect(RoomArchiveBody.array().parse(api.bodies)).toHaveLength(1);
  expect(api.heard).toEqual([[false, "Launch"]]);
});

// fails if: a refused restore leaves the band without the reason
it("a refused restore says why in the band, and the Room stays archived", async () => {
  renderRoom(
    { [EVENTS]: EMPTY, [RESTORE]: refused(403, "forbidden", "Only admins of the Room can restore it.") },
    ADA,
    { ...AS_ADMIN, archived: true },
  );

  fireEvent.click(await screen.findByRole("button", { name: "Restore Room" }));

  expect(await within(band()).findByRole("alert")).toHaveTextContent("Only admins of the Room can restore it.");
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
});

// fails if: a member does not get the Room back when an admin restores it in another tab
it("a restore by an admin reaches a member with the archived Room open, and the composer comes back", async () => {
  const { live, heard } = renderRoom({ [EVENTS]: EMPTY }, BEA, { ...ROOM, archived: true });
  const source = await stream(live);
  expect(await screen.findByRole("region", { name: "Archived" })).toBeVisible();

  arrives(source, change(1, "room.restored"));

  expect(await composer()).toBeVisible();
  expect(heard).toEqual([[false, "Launch"]]);
});

// fails if: a message refused for another reason is kept as if the Room were archived, instead of going back to the
// composer with the reason
it("a message refused for another reason goes back to the composer, not to the archived Room's band", async () => {
  renderRoom(
    { [EVENTS]: EMPTY, [MESSAGES]: refused(409, "too_many_agents", "Mention at most 3 agents in a message.") },
    BEA,
  );
  const box = await composer();
  fireEvent.change(box, { target: { value: "ship it" } });
  fireEvent.keyDown(box, { key: "Enter" });

  expect(await screen.findByText("Mention at most 3 agents in a message.")).toBeVisible();
  expect(await composer()).toHaveValue("ship it");
});

// fails if: the reason of a failed restore stays while the next attempt is on its way
it("trying the restore again clears the reason of the failed attempt while it is on its way", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  renderRoom({ [EVENTS]: EMPTY, [RESTORE]: [new Error("offline"), held.promise] }, ADA, {
    ...AS_ADMIN,
    archived: true,
  });

  fireEvent.click(await screen.findByRole("button", { name: "Restore Room" }));
  expect(await within(band()).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  fireEvent.click(within(band()).getByRole("button", { name: "Restore Room" }));

  expect(await within(band()).findByRole("button", { name: "Restoring…" })).toBeDisabled();
  expect(within(band()).queryByRole("alert")).toBeNull();
});

const OLGA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9",
  name: "Olga Prado",
  email: "olga@example.com",
  photoVersion: null,
};

// fails if: an Owner reading an archived Room they are not in is offered Join Room, which the Room refuses (#439), or
// one reading a Room that is not archived is not
it.each([
  [false, 1],
  [true, 0],
])(
  "an Owner reading a Room they are not in, archived: %s, is offered Join Room %i times",
  async (archived, offered) => {
    const api = renderRoom({ [EVENTS]: EMPTY, [`POST /api/rooms/${ROOM_ID}/join`]: new Error("offline") }, OLGA, {
      ...ROOM,
      archived,
    });

    const panel = await openSettings();
    const join = within(panel).queryAllByRole("button", { name: "Join Room" });

    expect(join).toHaveLength(offered);
    for (const button of join) fireEvent.click(button);
    await waitFor(() =>
      expect(api.requests.filter((call) => call === `POST /api/rooms/${ROOM_ID}/join`)).toHaveLength(offered),
    );
  },
);

const ATLAS_ID = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const asked = {
  seq: 1,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000101",
  type: "message.posted",
  author: { type: "user", id: BEA.id },
  payload: { text: "Can Atlas sum up the risks?" },
  createdAt: "2026-10-02T10:00:00.000Z",
};
const failed = {
  seq: 2,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000102",
  type: "run.state_changed",
  author: { type: "system" },
  payload: { runId: RUN, agentId: ATLAS_ID, triggerSeq: 1, status: "failed", requestedBy: BEA.id },
  createdAt: "2026-10-02T10:00:00.000Z",
};

// fails if: the line of a failed run offers Try again in an archived Room, which refuses it (#439), even when an API
// from before #441 says it may; or stops offering it in a Room that is not archived
it.each([
  [false, "Try againDismiss"],
  [true, "Dismiss"],
])("the line of a failed run in a Room archived: %s offers %s", async (archived, buttons) => {
  const api = renderRoom(
    {
      [EVENTS]: { status: 200, body: { events: [asked, failed], lastSeq: 2 } },
      [`POST /api/rooms/${ROOM_ID}/runs/${RUN}/retry`]: new Error("offline"),
      [`/api/rooms/${ROOM_ID}/runs/attention`]: {
        status: 200,
        body: {
          runs: [{ ...failed.payload, canDismiss: true, canRetry: true, canSeeRun: false, canEditAgent: false }],
        },
      },
    },
    BEA,
    { ...ROOM, archived, agents: [{ agentId: ATLAS_ID, name: "Atlas", archived: false }] },
  );

  const line = await screen.findByRole("status", { name: "Atlas needs attention" });

  expect(
    within(line)
      .getAllByRole("button")
      .map((button) => button.textContent)
      .join(""),
  ).toBe(buttons);
  const retry = within(line).queryAllByRole("button", { name: "Try again" });
  for (const button of retry) fireEvent.click(button);
  await waitFor(() =>
    expect(api.requests.filter((call) => call === `POST /api/rooms/${ROOM_ID}/runs/${RUN}/retry`)).toHaveLength(
      retry.length,
    ),
  );
});
