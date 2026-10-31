import { RoomArchiveBody } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { AllRooms } from "./all-rooms.tsx";

// #441: an Owner archives a Room from Manage → All rooms, from the menu of its row.

const ADA = { userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace" };
const BEA = { userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea Souza" };
const room = (n: number, name: string, extra: object) => ({
  id: `room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c${n}`,
  name,
  createdAt: "2026-10-02T10:00:00.000Z",
  admins: [ADA, BEA],
  memberCount: n + 1,
  ...extra,
});
const OLD = room(1, "Old launch", { isMember: false, archived: true });
const DESIGN = room(2, "Design team", { isMember: true });
const OPS = room(3, "Ops", { isMember: false });
const GENERAL = room(4, "General", { isMember: true, isDefault: true });
const ALL = { status: 200, body: { rooms: [OLD, DESIGN, OPS, GENERAL] } };
const ARCHIVED = {
  status: 201,
  body: {
    seq: 4,
    eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000004",
    type: "room.archived",
    author: { type: "user", id: ADA.userId },
    payload: {},
    createdAt: "2026-10-02T10:00:00.000Z",
  },
};
const refused = (status: number, code: string, detail: string) => ({
  status,
  body: { type: "about:blank", title: "Refused", status, code, detail },
});

function renderAllRooms(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch({ "/api/rooms/all": ALL, ...routes });
  const heard: Array<{ id: string; name: string }> = [];
  let signedOut = 0;
  render(
    <AllRooms
      client={createApiClient({ fetch: api.fetch })}
      workspaceName="Acme"
      failureText={(failure) => `Failed: ${failure}`}
      onSignedOut={() => signedOut++}
      onOpenRoom={() => undefined}
      onArchived={(archivedRoom) => heard.push({ id: archivedRoom.id, name: archivedRoom.name })}
    />,
  );
  return { ...api, heard, signedOut: () => signedOut };
}

const rows = () =>
  within(screen.getByRole("list", { name: "Rooms of the workspace" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);

/** Opens the menu of the row of `name` and chooses Archive: the confirmation opens. */
async function ask(name: string) {
  fireEvent.keyDown(await screen.findByRole("button", { name: `Actions for ${name}` }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
  await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
  return screen.findByRole("alertdialog", { name: `Archive ${name}?` });
}

// fails if: an archived Room has no badge, offers to be archived again, the General offers Archive (#711), or the
// others lose their menu
it("an archived Room and the General have no menu; the others have Archive in theirs", async () => {
  renderAllRooms({});

  await screen.findByRole("list", { name: "Rooms of the workspace" });
  expect(rows()).toEqual([
    "Old launchArchivedAda Lovelace, Bea Souza2",
    "Design teamMemberAda Lovelace, Bea Souza3",
    "OpsAda Lovelace, Bea Souza4",
    "GeneralMemberAda Lovelace, Bea Souza5",
  ]);
  expect(screen.queryByRole("button", { name: "Actions for Old launch" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Actions for General" })).toBeNull();
  expect(screen.getByRole("button", { name: "Actions for Ops" })).toBeEnabled();
});

// fails if: Archive goes out unconfirmed, the confirmation does not say what happens, or the row does not follow
it("Archive asks first, saying what happens, and the row turns archived once the API takes it", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const api = renderAllRooms({ [`POST /api/rooms/${OPS.id}/archive`]: held.promise });

  const dialog = await ask("Ops");
  expect(dialog).toHaveAccessibleDescription(
    "Ops becomes read-only and moves to Archived for everyone in it. Queued runs, runs in progress and pending approvals are canceled. An admin can restore it, and nothing is deleted.",
  );
  expect(api.bodies).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
  expect(await within(dialog).findByText("Archiving Ops…")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Archiving…" })).toBeDisabled();

  held.resolve(ARCHIVED);

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(rows()[2]).toBe("OpsArchivedAda Lovelace, Bea Souza4");
  expect(screen.queryByRole("button", { name: "Actions for Ops" })).toBeNull();
  expect(rows()[1]).toBe("Design teamMemberAda Lovelace, Bea Souza3");
  expect(RoomArchiveBody.array().parse(api.bodies)).toHaveLength(1);
  // The Owner is not in Ops: nothing changes in their Rooms.
  expect(api.heard).toEqual([]);
});

// fails if: archiving a Room the Owner is in leaves it among their Rooms
it("archiving a Room the Owner is in tells Work, which takes it out of their Rooms", async () => {
  const api = renderAllRooms({ [`POST /api/rooms/${DESIGN.id}/archive`]: ARCHIVED });

  fireEvent.click(within(await ask("Design team")).getByRole("button", { name: "Archive" }));

  await waitFor(() => expect(api.heard).toEqual([{ id: DESIGN.id, name: "Design team" }]));
});

// fails if: a refusal closes the confirmation without the reason or marks the row archived; Cancel does not close it
it("a refused archive keeps the confirmation with the reason; Cancel closes it and the row stays", async () => {
  renderAllRooms({
    [`POST /api/rooms/${OPS.id}/archive`]: refused(
      409,
      "default_room_not_archivable",
      "The workspace's default Room can't be archived.",
    ),
  });

  const dialog = await ask("Ops");
  fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
  expect(await within(dialog).findByText("The workspace's default Room can't be archived.")).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(rows()[2]).toBe("OpsAda Lovelace, Bea Souza4");
});

// fails if: an archive without a definite answer is sent again as a new change, instead of with its eventId
it("an archive that did not reach the API is tried again with the same eventId", async () => {
  const api = renderAllRooms({
    [`POST /api/rooms/${OPS.id}/archive`]: [new Error("offline"), ARCHIVED],
  });

  const dialog = await ask("Ops");
  fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
  expect(await within(dialog).findByText("Failed: unreachable")).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  const [first, second] = RoomArchiveBody.array().parse(api.bodies);
  expect(second?.eventId).toBe(first?.eventId);
});

// fails if: an ended session is shown as a failure instead of signing the person out
it("an archive answered with an ended session signs the person out", async () => {
  const api = renderAllRooms({
    [`POST /api/rooms/${OPS.id}/archive`]: refused(401, "unauthenticated", "Sign in again."),
  });

  fireEvent.click(within(await ask("Ops")).getByRole("button", { name: "Archive" }));

  await waitFor(() => expect(api.signedOut()).toBe(1));
});
