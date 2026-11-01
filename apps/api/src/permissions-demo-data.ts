import {
  addRoomAgent,
  addRoomMember,
  createRoom,
  type Deps,
  entryAccess,
  listRooms,
  withAgentLibrary,
} from "@agora/domain";
import { seedLibraryDemoData } from "./library-demo-data.ts";
import { messageEventId } from "./sample-data.ts";

// #312: the demo of the epic "Permissões e gate" (#313) runs where the Library's (#262) ran, and adds to its data
// Bruno and a Room that Julia runs, with Bruno, the Owner and Atlas in it. The rest is what the demo shows, done by
// hand: the Collections, the grants, their links to the Room and the access taken away. Written through the same use
// cases as the web.

const ROOM = "Sales desk";
const BRUNO = { name: "Bruno Martins", email: "bruno@northwind.test" };

/**
 * Writes the Library's demo data, then Bruno and Julia's Room with Bruno, Helena and Atlas. As in the demo data, each
 * step looks for what it would write first, and every event goes with an id fixed by where it goes, so running it
 * again changes nothing.
 */
export async function seedPermissionsDemoData(deps: Deps): Promise<void> {
  const { owner, members, atlasId, join } = await seedLibraryDemoData(deps);
  const julia = members.get("julia@northwind.test");
  if (!julia) throw new Error("The demo data has no Julia to run the permissions' Room");
  const bruno = await join(BRUNO);

  let roomId = (await listRooms(deps, julia)).find((room) => room.name === ROOM)?.id;
  if (!roomId) {
    const created = await createRoom(deps, julia, { name: ROOM });
    if (!created.ok) throw new Error(`The permissions' Room was refused: ${created.error.code}`);
    roomId = created.value.id;
  }
  for (const [email, person] of [
    [BRUNO.email, bruno],
    ["helena@northwind.test", owner],
  ] as const) {
    const added = await addRoomMember(
      deps,
      julia,
      { roomId, eventId: messageEventId(email, `${ROOM}\nmember`, 0), userId: person.userId },
      entryAccess,
    );
    if (!added.ok && added.error.code !== "already_a_member") {
      throw new Error(`${email} was refused in the permissions' Room: ${added.error.code}`);
    }
  }
  const agentAdded = await addRoomAgent(withAgentLibrary(deps), julia, {
    roomId,
    eventId: messageEventId("Atlas", `${ROOM}\nagent`, 0),
    agentId: atlasId,
  });
  if (!agentAdded.ok && agentAdded.error.code !== "agent_already_in_room") {
    throw new Error(`Atlas was refused in the permissions' Room: ${agentAdded.error.code}`);
  }
}
