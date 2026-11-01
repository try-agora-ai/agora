import {
  addRoomAgent,
  addRoomMember,
  createRoom,
  type Deps,
  entryAccess,
  listRooms,
  withAgentLibrary,
} from "@agora/domain";
import { type DemoData, seedDemoData } from "./demo-data.ts";
import { messageEventId } from "./sample-data.ts";

// #261: the demo of the epic "Library na Room" (#262) starts from the demo of the epic 1 and a Room that Julia runs,
// with Igor and Atlas in it. The rest of the walkthrough is what the demo shows, done by hand: connecting Notion and
// Drive, the Collection, Julia's grant and the link to the Room. Written through the same use cases as the web.

const ROOM = "Handbook questions";

/**
 * Writes the demo data, then Julia's Room with Igor and Atlas. As in the demo data, each step looks for what it would
 * write first, and every event goes with an id fixed by where it goes, so running it again changes nothing. Returns
 * what the demo wrote, for the demo of the permissions (#312) that builds on this one.
 */
export async function seedLibraryDemoData(deps: Deps): Promise<DemoData> {
  const demo = await seedDemoData(deps);
  const { members, atlasId } = demo;
  const julia = members.get("julia@northwind.test");
  const igor = members.get("igor@northwind.test");
  if (!julia || !igor) throw new Error("The demo data has no Julia or Igor to run the Library's Room");

  let roomId = (await listRooms(deps, julia)).find((room) => room.name === ROOM)?.id;
  if (!roomId) {
    const created = await createRoom(deps, julia, { name: ROOM });
    if (!created.ok) throw new Error(`The Library's Room was refused: ${created.error.code}`);
    roomId = created.value.id;
  }
  const added = await addRoomMember(
    deps,
    julia,
    { roomId, eventId: messageEventId("igor@northwind.test", `${ROOM}\nmember`, 0), userId: igor.userId },
    entryAccess,
  );
  if (!added.ok && added.error.code !== "already_a_member") {
    throw new Error(`Igor was refused in the Library's Room: ${added.error.code}`);
  }
  const agentAdded = await addRoomAgent(withAgentLibrary(deps), julia, {
    roomId,
    eventId: messageEventId("Atlas", `${ROOM}\nagent`, 0),
    agentId: atlasId,
  });
  if (!agentAdded.ok && agentAdded.error.code !== "agent_already_in_room") {
    throw new Error(`Atlas was refused in the Library's Room: ${agentAdded.error.code}`);
  }
  return demo;
}
