import {
  type AuthContext,
  addRoomAgent,
  addRoomMember,
  agentCollections,
  agentSkills,
  agentTools,
  createAgent,
  createRoom,
  createWorkspaceWithDefaultRoom,
  type Deps,
  entryAccess,
  listAgents,
  listRooms,
  postMessage,
  resolveViewer,
} from "@agora/domain";
import { cookieOf, messageEventId } from "./sample-data.ts";

// #23: the demo of the epic "Room viva", the data the README's walkthrough starts from. Made up, as the sample data
// of #133, and written through the same use cases as the web; only the people and their place in the workspace come
// from the direct sign-in.

const WORKSPACE = "Northwind";
const OWNER = { name: "Helena Prado", email: "helena@northwind.test" };
const MEMBERS = [
  { name: "Igor Santos", email: "igor@northwind.test" },
  { name: "Julia Reis", email: "julia@northwind.test" },
];
const ATLAS = {
  name: "Atlas",
  description: "Summarizes what the Room agreed on.",
  instructions:
    "You are Atlas, the team's assistant. Answer in a few short sentences. When asked for a summary, list what the " +
    "people in the Room agreed on.",
  model: "gpt-5-mini",
};
const ROOM = "Launch planning";
/** Who writes each message of the Room, by email, in the order they appear. Igor creates the Room. */
const MESSAGES: Array<[string, string]> = [
  ["igor@northwind.test", "Let's plan the launch of the new onboarding here."],
  ["julia@northwind.test", "I can have the release notes ready by Thursday."],
  ["igor@northwind.test", "Great. Then we ship on Friday morning."],
  ["julia@northwind.test", "Agreed, and I'll warn support on Thursday afternoon."],
];

/**
 * What the demo wrote that the Library's demo builds on (#261): the members, by email, and Atlas. #312: the Owner, and
 * how a person joins the demo workspace, for the demo of the permissions.
 */
export type DemoData = {
  owner: AuthContext;
  members: Map<string, AuthContext>;
  atlasId: string;
  join: (sample: { name: string; email: string }) => Promise<AuthContext>;
};

/**
 * Writes the demo workspace, its Owner and two members, the agent Atlas and a Room with Atlas, both members and a
 * few messages. Each step looks for what it would write first, and every event goes with an id fixed by where it
 * goes, so running it again changes nothing. It refuses where the identity offers no direct sign-in, which the
 * configuration allows only with DEV_SIGN_IN=true in development.
 */
export async function seedDemoData(deps: Deps): Promise<DemoData> {
  const direct = deps.identity.directSignIn;
  if (!direct) throw new Error("The demo data needs DEV_SIGN_IN=true and NODE_ENV=development");

  const people = await direct.listPeople();
  const personWith = async (sample: { name: string; email: string }) => {
    const existing = people.find((person) => person.email === sample.email);
    if (existing) return { userId: existing.id, workspaceName: existing.workspaceName };
    return { userId: (await direct.createPerson(sample)).userId, workspaceName: null };
  };
  const authOf = async (userId: string) => {
    const response = await direct.signInAs(new Request("http://seed.local/"), { userId, returnTo: "/" }, deps.logger);
    if (!response) throw new Error("A demo person just created cannot sign in");
    const viewer = await resolveViewer(deps, new Headers({ cookie: cookieOf(response) }));
    if (!viewer) throw new Error("The session of a demo person was not read back");
    return viewer;
  };

  const owner = await personWith(OWNER);
  if (owner.workspaceName !== null && owner.workspaceName !== WORKSPACE) {
    throw new Error(`${OWNER.email} already belongs to the workspace ${owner.workspaceName}`);
  }
  const ownerViewer = await authOf(owner.userId);
  let ownerAuth = ownerViewer.auth;
  if (!ownerAuth) {
    const workspace = await createWorkspaceWithDefaultRoom(deps, ownerViewer, { name: WORKSPACE });
    if (!workspace.ok) throw new Error(`The demo workspace was refused: ${workspace.error.code}`);
    ownerAuth = (await authOf(owner.userId)).auth;
    if (!ownerAuth) throw new Error("The demo Owner has no workspace after creating it");
  }

  const workspaceId = ownerAuth.workspaceId;
  /** The person with `sample`'s email, a member of the demo workspace: created and added when missing. */
  const join = async (sample: { name: string; email: string }) => {
    const member = await personWith(sample);
    if (member.workspaceName === null) {
      await direct.addToWorkspace({ userId: member.userId, workspaceId, role: "member" });
    } else if (member.workspaceName !== WORKSPACE) {
      throw new Error(`${sample.email} already belongs to the workspace ${member.workspaceName}`);
    }
    const auth = (await authOf(member.userId)).auth;
    if (!auth) throw new Error(`${sample.email} has no workspace after joining the demo one`);
    return auth;
  };
  const members = new Map<string, AuthContext>();
  for (const sample of MEMBERS) members.set(sample.email, await join(sample));

  const withTools = { ...deps, agentTools, agentSkills, agentCollections };
  let atlas = (await listAgents(withTools, ownerAuth)).agents.find((agent) => agent.name === ATLAS.name);
  if (!atlas) {
    const created = await createAgent(withTools, ownerAuth, ATLAS);
    if (!created.ok) throw new Error(`The demo agent was refused: ${created.error.code}`);
    atlas = created.value;
  }

  const igor = members.get("igor@northwind.test");
  if (!igor) throw new Error("The demo Room has no one to create it");
  let roomId = (await listRooms(deps, igor)).find((room) => room.name === ROOM)?.id;
  if (!roomId) {
    const created = await createRoom(deps, igor, { name: ROOM });
    if (!created.ok) throw new Error(`The demo Room was refused: ${created.error.code}`);
    roomId = created.value.id;
  }
  for (const [email, auth] of members) {
    if (auth === igor) continue;
    const added = await addRoomMember(
      deps,
      igor,
      {
        roomId,
        eventId: messageEventId(email, `${ROOM}\nmember`, 0),
        userId: auth.userId,
      },
      entryAccess,
    );
    if (!added.ok && added.error.code !== "already_a_member") {
      throw new Error(`The demo member was refused: ${added.error.code}`);
    }
  }
  const agentAdded = await addRoomAgent(deps, igor, {
    roomId,
    eventId: messageEventId(ATLAS.name, `${ROOM}\nagent`, 0),
    agentId: atlas.id,
  });
  if (!agentAdded.ok && agentAdded.error.code !== "agent_already_in_room") {
    throw new Error(`The demo agent was refused in the Room: ${agentAdded.error.code}`);
  }
  // A resent id returns the stored message instead of a copy (ADR-0030): each message goes with the same id each run.
  for (const [index, [email, text]] of MESSAGES.entries()) {
    const auth = members.get(email);
    if (!auth) throw new Error(`${email} is not a demo member`);
    const posted = await postMessage(deps, auth, { roomId, eventId: messageEventId(email, ROOM, index), text });
    if (!posted.ok) throw new Error(`The demo message was refused: ${posted.error.code}`);
  }
  return { owner: ownerAuth, members, atlasId: atlas.id, join };
}
