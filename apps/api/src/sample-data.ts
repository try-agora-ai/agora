import { randomUUID } from "node:crypto";
import { createRoom, createWorkspace, type Deps, postMessage, resolveViewer } from "@agora/domain";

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
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

/**
 * Writes the sample workspaces, people, Rooms and messages. Running it again changes nothing. It refuses where the
 * identity offers no direct sign-in, which the configuration allows only with DEV_SIGN_IN=true in development.
 */
export async function seedSampleData(deps: Deps): Promise<{ seeded: boolean }> {
  const direct = deps.identity.directSignIn;
  if (!direct) throw new Error("The sample data needs DEV_SIGN_IN=true and NODE_ENV=development");
  const sampleEmails = new Set(WORKSPACES.flatMap((w) => [w.owner.email, w.member.email]));
  if ((await direct.listPeople()).some((person) => sampleEmails.has(person.email))) return { seeded: false };

  const signIn = async (userId: string) => {
    const response = await direct.signInAs(new Request("http://seed.local/"), { userId, returnTo: "/" }, deps.logger);
    if (!response) throw new Error("The sample person just created cannot sign in");
    return new Headers({ cookie: cookieOf(response) });
  };
  const fill = async (headers: Headers, person: SamplePerson) => {
    const auth = (await resolveViewer(deps, headers))?.auth;
    if (!auth) throw new Error(`${person.email} has no workspace to write the sample Rooms in`);
    for (const room of person.rooms) {
      const created = await createRoom(deps, auth, { name: room.name });
      if (!created.ok) throw new Error(`The sample Room was refused: ${created.error.code}`);
      for (const text of room.messages) {
        const posted = await postMessage(deps, auth, { roomId: created.value.id, eventId: randomUUID(), text });
        if (!posted.ok) throw new Error(`The sample message was refused: ${posted.error.code}`);
      }
    }
  };

  for (const sample of WORKSPACES) {
    const owner = await direct.createPerson(sample.owner);
    const ownerSession = await signIn(owner.userId);
    const viewer = await resolveViewer(deps, ownerSession);
    if (!viewer) throw new Error("The session of the sample Owner was not read back");
    const workspace = await createWorkspace(deps, viewer, ownerSession, { name: sample.name });
    if (!workspace.ok) throw new Error(`The sample workspace was refused: ${workspace.error.code}`);
    await fill(ownerSession, sample.owner);

    const member = await direct.createPerson(sample.member);
    await direct.addToWorkspace({ userId: member.userId, workspaceId: workspace.value.id, role: "member" });
    await fill(await signIn(member.userId), sample.member);
  }
  return { seeded: true };
}
