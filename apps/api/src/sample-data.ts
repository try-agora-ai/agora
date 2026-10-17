import { createHash } from "node:crypto";
import {
  createRoom,
  createWorkspaceWithDefaultRoom,
  type Deps,
  listRoomEvents,
  listRooms,
  postMessage,
  resolveViewer,
} from "@agora/domain";

// #133: the sample data of a local machine, to look at the screens and at the isolation between two workspaces.
// It goes through the same use cases as the web; only the people and their workspace membership come from the
// direct sign-in, which is how they exist without Google or Microsoft.

type SamplePerson = { name: string; email: string; rooms: Array<{ name: string; messages: string[] }> };
type SampleWorkspace = { name: string; owner: SamplePerson; member: SamplePerson };

const WORKSPACES: SampleWorkspace[] = [
  {
    name: "Acme",
    owner: {
      name: "Ana Lima",
      email: "ana@acme.test",
      rooms: [
        {
          name: "Launch plan",
          messages: [
            "Kicking off the launch plan for the new onboarding.",
            "First draft of the timeline is in the doc, comments welcome.",
            "Let's freeze the scope by Friday.",
          ],
        },
        {
          name: "Weekly sync",
          messages: [
            "Agenda for Monday: hiring, launch, support backlog.",
            "Support backlog is down to 12.",
            "Thanks!",
          ],
        },
      ],
    },
    member: {
      name: "Bruno Costa",
      email: "bruno@acme.test",
      rooms: [
        {
          name: "Design review",
          messages: ["New sign-in screens are ready for review.", "Two variants of the empty state.", "Ping me here."],
        },
      ],
    },
  },
  {
    name: "Globex",
    owner: {
      name: "Carla Dias",
      email: "carla@globex.test",
      rooms: [
        {
          name: "Hiring",
          messages: ["Three candidates for the backend role.", "Interviews next Tuesday.", "Scorecards due Wednesday."],
        },
      ],
    },
    member: {
      name: "Davi Rocha",
      email: "davi@globex.test",
      rooms: [
        {
          name: "Onboarding",
          messages: ["Welcome aboard!", "Your laptop arrives on Monday.", "Ask anything here."],
        },
      ],
    },
  },
];

/** `name=value` of each cookie a response sets, as a `cookie` request header. */
export const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

/** The namespace of the sample messages' ids, fixed so every seed derives the same ones. */
const SAMPLE_NAMESPACE = Buffer.from("f0bccfc690884c72804d37acd0633abc", "hex");

/**
 * The same id on every run for the same message, so posting it again returns the stored event instead of a copy.
 * A UUID of version 5 (RFC 9562) from where the message goes: version 8 is the system's, and a person's event with
 * one is refused (ADR-0040).
 */
export function messageEventId(email: string, room: string, index: number) {
  const bytes = createHash("sha1").update(SAMPLE_NAMESPACE).update(`${email}\n${room}\n${index}`).digest();
  bytes[6] = 0x50 | ((bytes[6] ?? 0) & 0x0f); // version 5
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f); // variant 10
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Writes the sample workspaces, people, Rooms and messages. Each step first looks for what it would write, so a
 * run stopped halfway is completed by the next one and running it again changes nothing. It refuses where the
 * identity offers no direct sign-in, which the configuration allows only with DEV_SIGN_IN=true in development.
 */
export async function seedSampleData(deps: Deps): Promise<void> {
  const direct = deps.identity.directSignIn;
  if (!direct) throw new Error("The sample data needs DEV_SIGN_IN=true and NODE_ENV=development");

  // Read once: each sample person is looked up once, before the run changes them.
  const people = await direct.listPeople();
  const personWith = async (sample: SamplePerson) => {
    const existing = people.find((person) => person.email === sample.email);
    if (existing) return { userId: existing.id, hasWorkspace: existing.workspaceName !== null };
    const created = await direct.createPerson(sample);
    return { userId: created.userId, hasWorkspace: false };
  };
  const signIn = async (userId: string) => {
    const response = await direct.signInAs(new Request("http://seed.local/"), { userId, returnTo: "/" }, deps.logger);
    if (!response) throw new Error("The sample person just created cannot sign in");
    return new Headers({ cookie: cookieOf(response) });
  };
  const fill = async (headers: Headers, person: SamplePerson) => {
    const auth = (await resolveViewer(deps, headers))?.auth;
    if (!auth) throw new Error(`${person.email} has no workspace to write the sample Rooms in`);
    const existing = await listRooms(deps, auth);
    for (const room of person.rooms) {
      let roomId = existing.find((candidate) => candidate.name === room.name)?.id;
      // #215: what an existing Room already has is not sent again. Only the first page is read; a message not in it
      // is sent, and the log absorbs the resend, as it absorbs one with the same text.
      const stored = new Set<string>();
      if (roomId) {
        const page = await listRoomEvents(deps, auth, { roomId, limit: room.messages.length });
        if (!page.ok) throw new Error(`The sample Room cannot be read: ${page.error.code}`);
        for (const event of page.value.events) {
          if (event.type === "message.posted" && event.author.type === "user" && event.author.id === auth.userId) {
            stored.add(`${event.eventId}\n${event.payload.text}`);
          }
        }
      } else {
        const created = await createRoom(deps, auth, { name: room.name });
        if (!created.ok) throw new Error(`The sample Room was refused: ${created.error.code}`);
        roomId = created.value.id;
      }
      for (const [index, text] of room.messages.entries()) {
        const eventId = messageEventId(person.email, room.name, index);
        if (stored.has(`${eventId}\n${text}`)) continue;
        const posted = await postMessage(deps, auth, { roomId, eventId, text });
        if (!posted.ok) throw new Error(`The sample message was refused: ${posted.error.code}`);
      }
    }
  };

  for (const sample of WORKSPACES) {
    const owner = await personWith(sample.owner);
    const ownerSession = await signIn(owner.userId);
    const viewer = await resolveViewer(deps, ownerSession);
    if (!viewer) throw new Error("The session of the sample Owner was not read back");
    let workspaceId = viewer.auth?.workspaceId;
    const member = await personWith(sample.member);
    if (!workspaceId && member.hasWorkspace) {
      // The Owner was removed from the sample workspace, after promoting the member: these are development data,
      // so the Owner comes back to it as on the first run instead of founding a second one.
      workspaceId = (await resolveViewer(deps, await signIn(member.userId)))?.auth?.workspaceId;
      if (!workspaceId) throw new Error("The session of the sample member was not read back");
      await direct.addToWorkspace({ userId: owner.userId, workspaceId, role: "owner" });
    }
    if (!workspaceId) {
      const workspace = await createWorkspaceWithDefaultRoom(deps, viewer, { name: sample.name });
      if (!workspace.ok) throw new Error(`The sample workspace was refused: ${workspace.error.code}`);
      workspaceId = workspace.value.id;
    }
    await fill(ownerSession, sample.owner);

    // A member removed from the sample workspace comes back to it as on the first run (development data).
    if (!member.hasWorkspace) {
      await direct.addToWorkspace({ userId: member.userId, workspaceId, role: "member" });
    }
    await fill(await signIn(member.userId), sample.member);
  }
}
