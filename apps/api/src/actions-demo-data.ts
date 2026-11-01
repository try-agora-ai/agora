import {
  addRoomAgent,
  addRoomMember,
  agentCollections,
  agentSkills,
  agentTools,
  createAgent,
  createCollection,
  createRoom,
  type Deps,
  entryAccess,
  grantAccess,
  linkCollection,
  listAgents,
  listCollections,
  listRooms,
} from "@agora/domain";
import { seedDemoData } from "./demo-data.ts";
import { messageEventId } from "./sample-data.ts";

// #393: only the starting data. Connecting Linear, assigning the Tool and every action belong to the walkthrough.
export async function seedActionsDemoData(deps: Deps): Promise<void> {
  const { owner, atlasId, join } = await seedDemoData(deps);
  const ana = await join({ name: "Ana Souza", email: "ana@northwind.test" });
  const bruno = await join({ name: "Bruno Martins", email: "bruno@northwind.test" });
  let collectionId = (await listCollections(deps, owner)).collections.find((each) => each.name === "Delivery")?.id;
  if (!collectionId) {
    const made = await createCollection(deps, owner, { name: "Delivery", items: [] });
    if (!made.ok) throw new Error(`The actions' Collection was refused: ${made.error.code}`);
    collectionId = made.value.id;
  }
  for (const person of [ana, bruno]) {
    const granted = await grantAccess(deps, owner, { collectionId, userId: person.userId });
    if (!granted.ok) throw new Error(`The actions' grant was refused: ${granted.error.code}`);
  }
  let roomId = (await listRooms(deps, ana)).find((room) => room.name === "Action desk")?.id;
  if (!roomId) {
    const made = await createRoom(deps, ana, { name: "Action desk" });
    if (!made.ok) throw new Error(`The actions' Room was refused: ${made.error.code}`);
    roomId = made.value.id;
  }
  const added = await addRoomMember(
    deps,
    ana,
    {
      roomId,
      eventId: messageEventId("bruno", "actions-member", 0),
      userId: bruno.userId,
    },
    entryAccess,
  );
  if (!added.ok && added.error.code !== "already_a_member") {
    throw new Error(`The actions' member was refused: ${added.error.code}`);
  }
  const linked = await linkCollection(deps, ana, {
    roomId,
    eventId: messageEventId("delivery", "actions-collection", 0),
    collectionId,
  });
  if (!linked.ok && linked.error.code !== "collection_already_in_room") {
    throw new Error(`The actions' Collection link was refused: ${linked.error.code}`);
  }
  const withTools = { ...deps, agentTools, agentSkills, agentCollections };
  const agentIds = [atlasId];
  for (const [name, instructions] of [
    ["Analista", "You are Analista. Compute the requested number and post it in this Room."],
    ["Redator", "You are Redator. Use wait_for_run for Analista before writing, then include the number it posted."],
  ] as const) {
    let agent = (await listAgents(withTools, owner)).agents.find((each) => each.name === name);
    if (!agent) {
      const made = await createAgent(withTools, owner, {
        name,
        description: `The actions walkthrough's ${name}.`,
        instructions,
        model: "gpt-5-mini",
      });
      if (!made.ok) throw new Error(`The actions' agent was refused: ${made.error.code}`);
      agent = made.value;
    }
    agentIds.push(agent.id);
  }
  for (const agentId of agentIds) {
    const present = await addRoomAgent(deps, ana, {
      roomId,
      eventId: messageEventId(agentId, "actions-agent", 0),
      agentId,
    });
    if (!present.ok && present.error.code !== "agent_already_in_room") {
      throw new Error(`The actions' agent was refused in the Room: ${present.error.code}`);
    }
  }
}
