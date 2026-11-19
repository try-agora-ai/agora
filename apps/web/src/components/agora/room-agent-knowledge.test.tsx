import { AddRoomAgentBody, RequestAccessBody } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

// #756 (ADR-0082): an agent brings the Collections it knows into the Room. Add agent says what each one brings, and an
// agent members cannot read is refused with who lacks what; the admin only learns the names of those they read.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const SCOUT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";
const NOVA = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d5";
const SALES = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const DOCS = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";
const NAMES = ["Bea Souza", "Cal Reis", "Dan Lima", "Eva Melo", "Flo Dias", "Gus Paz"];
const MEMBERS = NAMES.map((name, index) => ({
  userId: `user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f${index}`,
  name,
  role: "member" as const,
}));

const catalogAgent = (
  id: string,
  name: string,
  collections: { id: string; name: string }[],
  hiddenCollectionCount: number,
) => ({
  id,
  name,
  description: `${name} helps`,
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 1,
  archived: false,
  createdBy: { id: ADA.id, name: ADA.name },
  editedBy: { id: ADA.id, name: ADA.name },
  canManage: true,
  tools: [],
  skills: [],
  collections,
  hiddenCollectionCount,
});
const CATALOG = {
  status: 200,
  body: {
    agents: [
      catalogAgent(
        ATLAS,
        "Atlas",
        [
          { id: SALES, name: "Sales playbook" },
          { id: DOCS, name: "Product docs" },
        ],
        0,
      ),
      catalogAgent(SCOUT, "Scout", [{ id: SALES, name: "Sales playbook" }], 2),
      catalogAgent(NOVA, "Nova", [], 0),
    ],
    canCreate: true,
  },
};

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], onSignedOut: () => void = () => undefined) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    ...routes,
  });
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={roomAs(
        {
          id: ROOM_ID,
          name: "Launch plan",
          createdAt: "2026-10-02T10:00:00.000Z",
          members: [{ userId: ADA.id, name: ADA.name, role: "admin" as const }, ...MEMBERS],
          agents: [],
        },
        ADA.id,
      )}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={onSignedOut}
      onRemoved={() => undefined}
    />,
  );
  return Object.assign(api, { live });
}

async function openAgentsStep(api: ReturnType<typeof renderRoom>) {
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  const panel = screen.getByRole("complementary", { name: "Room details" });
  act(() => api.live.latest().emit("ready", { rooms: [] }));
  fireEvent.click(within(panel).getByRole("button", { name: "Agents" }));
  fireEvent.click(within(panel).getByRole("button", { name: "Add agent" }));
  const step = within(panel).getByRole("region", { name: "Add agents to Launch plan" });
  await within(step).findByRole("checkbox", { name: "Atlas" });
  return step;
}

const optionOf = (step: HTMLElement, name: string) =>
  within(step).getByRole("checkbox", { name }).closest("label")?.textContent;

// fails if: an agent's row leaves out a Collection it brings, names one the admin cannot read, or an agent that
// brings nothing loses what it does
it("each agent's row says what it brings: by name what the admin reads, the others counted", async () => {
  const step = await openAgentsStep(renderRoom({ "/api/agents": CATALOG }));

  expect(optionOf(step, "Atlas")).toContain("Brings Sales playbook, Product docs");
  expect(optionOf(step, "Scout")).toContain("Brings Sales playbook, 2 Collections you can't read");
  expect(optionOf(step, "Nova")).toContain("Nova helps");
  expect(optionOf(step, "Nova")).not.toContain("Brings");
});

// #945: the preview before the admin confirms; a refusal after it is access that changed in between.
const SCOUT_ENTRY = `/api/rooms/${ROOM_ID}/agents/${SCOUT}/entry`;
const CLEAR = { status: 200, body: { missingAccess: [] } };

const refused = (userIds: string[], collections: { collectionId: string; name: string }[], hidden: number) => ({
  status: 409,
  body: {
    type: "about:blank",
    status: 409,
    code: "members_without_access",
    title: "Members without access",
    detail: "Members of the Room cannot read what this agent knows.",
    ...(userIds.length > 0 && { userIds }),
    ...(collections.length > 0 && { collections }),
    ...(hidden > 0 && { hiddenCollectionCount: hidden }),
  },
});

// fails if: the refusal leaves out who lacks access or what they lack, lists more than five people, names a Collection
// the admin cannot read, offers to request access for them, sends them to the agent's page they cannot see (#945),
// keeps the refused agent chosen, or drops the agents chosen after it
it("a refused agent names who can't read it and what they need, and tells to ask an Owner", async () => {
  const api = renderRoom({
    "/api/agents": CATALOG,
    [SCOUT_ENTRY]: CLEAR,
    [`POST /api/rooms/${ROOM_ID}/agents`]: refused(
      MEMBERS.map((member) => member.userId),
      [{ collectionId: SALES, name: "Sales playbook" }],
      2,
    ),
  });
  const step = await openAgentsStep(api);
  fireEvent.click(within(step).getByRole("checkbox", { name: "Scout" }));
  // Chosen once the preview answers: Scout comes first.
  await waitFor(() => expect(within(step).getByRole("checkbox", { name: "Scout" })).toBeChecked());
  fireEvent.click(within(step).getByRole("checkbox", { name: "Nova" }));
  fireEvent.click(await within(step).findByRole("button", { name: "Add 2 agents" }));

  const alert = await within(step).findByRole("alert");
  expect([...alert.querySelectorAll("p, li")].map((line) => line.textContent)).toEqual([
    "Can't add Scout",
    "These people can't read what Scout knows:",
    ...NAMES.slice(0, 5),
    "+1 more",
    "They need access to Sales playbook and 2 Collections you can't read. Ask an Owner to give it to them, then add Scout again.",
  ]);
  expect(within(step).queryByRole("button", { name: /Request access/ })).toBeNull();
  expect(AddRoomAgentBody.parse(api.bodies.at(-1))).toMatchObject({ agentId: SCOUT });
  expect(within(step).getByRole("checkbox", { name: "Scout" })).not.toBeChecked();
  expect(within(step).getByRole("checkbox", { name: "Nova" })).toBeChecked();
  expect(within(step).getByRole("button", { name: "Add 1 agent" })).toBeEnabled();
});

// fails if: a refusal whose Collections the admin reads none of names none, or one of five people counts "more"
it("a refusal of Collections the admin reads none of only counts them", async () => {
  const five = MEMBERS.slice(0, 5).map((member) => member.userId);
  const step = await openAgentsStep(
    renderRoom({
      "/api/agents": CATALOG,
      [SCOUT_ENTRY]: CLEAR,
      [`POST /api/rooms/${ROOM_ID}/agents`]: refused(five, [], 1),
    }),
  );
  fireEvent.click(within(step).getByRole("checkbox", { name: "Scout" }));
  fireEvent.click(await within(step).findByRole("button", { name: "Add 1 agent" }));

  const alert = await within(step).findByRole("alert");
  expect([...alert.querySelectorAll("p, li")].map((line) => line.textContent)).toEqual([
    "Can't add Scout",
    "These people can't read what Scout knows:",
    ...NAMES.slice(0, 5),
    "They need access to 1 Collection you can't read. Ask an Owner to give it to them, then add Scout again.",
  ]);
});

// fails if: a refusal of another kind is taken for one of access, or adding again leaves the last refusal on screen
it("another refusal shows its message, and adding again clears the refusal of access", async () => {
  const [bea] = MEMBERS;
  const archived = {
    status: 409,
    body: {
      type: "about:blank",
      status: 409,
      code: "agent_archived",
      title: "Agent archived",
      detail: "This agent is archived. Restore it in Library before adding it.",
    },
  };
  const step = await openAgentsStep(
    renderRoom({
      "/api/agents": CATALOG,
      [SCOUT_ENTRY]: CLEAR,
      [`POST /api/rooms/${ROOM_ID}/agents`]: [refused([bea?.userId ?? ""], [], 1), archived],
    }),
  );
  fireEvent.click(within(step).getByRole("checkbox", { name: "Scout" }));
  fireEvent.click(await within(step).findByRole("button", { name: "Add 1 agent" }));
  await within(step).findByText("Can't add Scout");

  fireEvent.click(within(step).getByRole("checkbox", { name: "Nova" }));
  fireEvent.click(await within(step).findByRole("button", { name: "Add 1 agent" }));

  await waitFor(() =>
    expect(within(step).getByRole("alert")).toHaveTextContent(
      "This agent is archived. Restore it in Library before adding it.",
    ),
  );
  expect(within(step).queryByText("Can't add Scout")).toBeNull();
});

// fails if: an agent added leaves the step open, or an agent the API could not be asked about shows no failure
it("an added agent closes the step, and one the API could not be reached for says so", async () => {
  const api = renderRoom({
    "/api/agents": CATALOG,
    [`POST /api/rooms/${ROOM_ID}/agents`]: [
      new TypeError("Failed to fetch"),
      {
        status: 201,
        body: {
          seq: 1,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
          type: "agent.added",
          author: { type: "user", id: ADA.id },
          payload: { agentId: NOVA, name: "Nova" },
          createdAt: "2026-10-02T10:00:00.000Z",
        },
      },
    ],
  });
  const step = await openAgentsStep(api);
  fireEvent.click(within(step).getByRole("checkbox", { name: "Nova" }));
  fireEvent.click(await within(step).findByRole("button", { name: "Add 1 agent" }));

  expect(await within(step).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  fireEvent.click(await within(step).findByRole("button", { name: "Add 1 agent" }));

  const panel = screen.getByRole("complementary", { name: "Room details" });
  await waitFor(() => expect(within(panel).queryByRole("region", { name: "Add agents to Launch plan" })).toBeNull());
});

// fails if: a refusal of access the API sent without its people breaks the step
it("a refusal of access without its people still says the agent can't be added", async () => {
  const step = await openAgentsStep(
    renderRoom({
      "/api/agents": CATALOG,
      [SCOUT_ENTRY]: CLEAR,
      [`POST /api/rooms/${ROOM_ID}/agents`]: refused([], [], 1),
    }),
  );
  fireEvent.click(within(step).getByRole("checkbox", { name: "Scout" }));
  fireEvent.click(await within(step).findByRole("button", { name: "Add 1 agent" }));

  const alert = await within(step).findByRole("alert");
  expect(alert.querySelectorAll("li")).toHaveLength(0);
  expect(alert).toHaveTextContent("Can't add Scout");
});

// fails if: choosing an agent some members cannot read is allowed without saying who and what before adding, names a
// Collection the admin cannot read, or an agent that brings nothing is asked about (#945)
it("choosing an agent some members can't read warns who before adding, and leaves it unchosen", async () => {
  const [bea] = MEMBERS;
  const api = renderRoom({
    "/api/agents": CATALOG,
    [SCOUT_ENTRY]: {
      status: 200,
      body: {
        missingAccess: [
          {
            userId: bea?.userId,
            name: "Bea Souza",
            collections: [{ id: SALES, name: "Sales playbook" }],
            hiddenCollectionCount: 1,
          },
        ],
      },
    },
  });
  const step = await openAgentsStep(api);
  fireEvent.click(within(step).getByRole("checkbox", { name: "Scout" }));
  fireEvent.click(within(step).getByRole("checkbox", { name: "Nova" }));

  const warning = await within(step).findByRole("status", { name: "Scout can't join" });
  expect([...warning.querySelectorAll("p, li")].map((line) => line.textContent)).toEqual([
    "Scout would be unavailable in this Room. These people can't read what it knows:",
    "Bea Souza can't read Sales playbook and 1 Collection you can't view.",
    "Ask an Owner to give them access, then add Scout.",
  ]);
  expect(within(step).getByRole("checkbox", { name: "Scout" })).not.toBeChecked();
  expect(within(step).getByRole("checkbox", { name: "Nova" })).toBeChecked();
  expect(api.requests.filter((call) => call.includes("/entry"))).toEqual([`GET ${SCOUT_ENTRY}`]);
});

// fails if: a preview the API could not answer chooses the agent anyway, or says nothing (#945)
it("an agent the preview could not be read for stays unchosen, and the step says why", async () => {
  const step = await openAgentsStep(
    renderRoom({ "/api/agents": CATALOG, [SCOUT_ENTRY]: new TypeError("Failed to fetch") }),
  );
  fireEvent.click(within(step).getByRole("checkbox", { name: "Scout" }));

  expect(await within(step).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  expect(within(step).getByRole("checkbox", { name: "Scout" })).not.toBeChecked();
});

// fails if: an agent can be chosen again while its preview is on its way, the others wait for it, or it stays
// unchoosable once the preview answered (#945)
it("an agent waits for its preview, unchoosable alone, and is chosen once it answers", async () => {
  let answer: (reply: { status: number; body: unknown }) => void = () => undefined;
  const pending = new Promise<{ status: number; body: unknown }>((resolve) => {
    answer = resolve;
  });
  const step = await openAgentsStep(renderRoom({ "/api/agents": CATALOG, [SCOUT_ENTRY]: pending }));
  const scout = within(step).getByRole("checkbox", { name: "Scout" });
  fireEvent.click(scout);

  await waitFor(() => expect(scout).toBeDisabled());
  expect(within(step).getByRole("checkbox", { name: "Nova" })).toBeEnabled();
  answer(CLEAR);

  await waitFor(() => expect(scout).toBeChecked());
  expect(scout).toBeEnabled();
});

// fails if: a session that ended while previewing an agent is not handed to sign-in, or says nothing (#945)
it("a preview answered with an ended session signs the person out and says so", async () => {
  let signedOut = 0;
  const step = await openAgentsStep(
    renderRoom(
      {
        "/api/agents": CATALOG,
        [SCOUT_ENTRY]: {
          status: 401,
          body: { type: "about:blank", status: 401, code: "unauthenticated", title: "Sign in" },
        },
      },
      () => {
        signedOut += 1;
      },
    ),
  );
  fireEvent.click(within(step).getByRole("checkbox", { name: "Scout" }));

  expect(await within(step).findByRole("alert")).toHaveTextContent("Your session ended.");
  expect(signedOut).toBe(1);
  expect(within(step).getByRole("checkbox", { name: "Scout" })).not.toBeChecked();
});

// #959: from the warning, the admin asks the Owners for the access of the members who keep the agent out.
const ACCESS_REQUESTS = `POST /api/rooms/${ROOM_ID}/access-requests`;
const lacking = (member: (typeof MEMBERS)[number] | undefined) => ({
  userId: member?.userId,
  name: member?.name,
  collections: [{ id: SALES, name: "Sales playbook" }],
  hiddenCollectionCount: 0,
});
const ASKED = { status: 201, body: { collections: [{ collectionId: SALES, name: "Sales playbook" }] } };

async function warnedAboutScout(routes: Parameters<typeof fakeApiFetch>[0]) {
  const [bea, cal] = MEMBERS;
  const api = renderRoom({
    "/api/agents": CATALOG,
    [SCOUT_ENTRY]: { status: 200, body: { missingAccess: [lacking(bea), lacking(cal)] } },
    ...routes,
  });
  const step = await openAgentsStep(api);
  fireEvent.click(within(step).getByRole("checkbox", { name: "Scout" }));
  const warning = await within(step).findByRole("status", { name: "Scout can't join" });
  return { api, step, warning, bea, cal };
}

// fails if: the warning offers no way to ask the Owners, a member it names is left out of the request, the request
// does not name the agent, or the admin is not told it went (#959)
it("the warning asks the Owners for every member it names, for the agent, and says it was sent", async () => {
  const { api, step, warning, bea, cal } = await warnedAboutScout({ [ACCESS_REQUESTS]: [ASKED, ASKED] });

  fireEvent.click(within(warning).getByRole("button", { name: "Ask Owners for access" }));

  expect(await within(warning).findByText("We emailed the Owners. Add Scout once they have access.")).toBeVisible();
  expect(within(warning).queryByRole("button", { name: "Ask Owners for access" })).toBeNull();
  expect(api.requests.filter((call) => call === ACCESS_REQUESTS)).toHaveLength(2);
  expect(api.bodies.map((body) => ({ ...RequestAccessBody.parse(body), eventId: undefined }))).toEqual([
    { eventId: undefined, userId: bea?.userId, agentId: SCOUT },
    { eventId: undefined, userId: cal?.userId, agentId: SCOUT },
  ]);
  expect(within(step).getByRole("checkbox", { name: "Scout" })).not.toBeChecked();
});

// fails if: a request that could not be sent is taken as sent, or asking again sends again for a member already asked
// for, or with a new eventId for the one that failed (#959)
it("a request that could not be sent says why; asking again sends only for who is left, with the same eventId", async () => {
  const { api, step, warning, cal } = await warnedAboutScout({
    [ACCESS_REQUESTS]: [ASKED, new TypeError("Failed to fetch"), ASKED],
  });

  fireEvent.click(within(warning).getByRole("button", { name: "Ask Owners for access" }));
  expect(await within(step).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  fireEvent.click(within(warning).getByRole("button", { name: "Ask Owners for access" }));

  expect(await within(warning).findByText("We emailed the Owners. Add Scout once they have access.")).toBeVisible();
  expect(within(step).queryByRole("alert")).toBeNull();
  const [, failed, again] = api.bodies.map((body) => RequestAccessBody.parse(body));
  expect([failed?.userId, again?.userId]).toEqual([cal?.userId, cal?.userId]);
  expect(again?.eventId).toBe(failed?.eventId);
  expect(api.bodies).toHaveLength(3);
});

// fails if: a refusal of the API is taken as sent or its message is not shown (#959)
it("a request the API refuses shows its message and keeps the button", async () => {
  const { warning, step } = await warnedAboutScout({
    [ACCESS_REQUESTS]: {
      status: 403,
      body: {
        type: "about:blank",
        status: 403,
        code: "forbidden",
        title: "Forbidden",
        detail: "Only admins of the Room can ask for access.",
      },
    },
  });

  fireEvent.click(within(warning).getByRole("button", { name: "Ask Owners for access" }));

  expect(await within(step).findByRole("alert")).toHaveTextContent("Only admins of the Room can ask for access.");
  expect(within(warning).getByRole("button", { name: "Ask Owners for access" })).toBeEnabled();
});

// fails if: the button can be pressed again while its requests are on their way, which would email the Owners twice
it("the button waits while the requests are on their way", async () => {
  let answer: (reply: { status: number; body: unknown }) => void = () => undefined;
  const pending = new Promise<{ status: number; body: unknown }>((resolve) => {
    answer = resolve;
  });
  const { warning } = await warnedAboutScout({ [ACCESS_REQUESTS]: [pending, ASKED] });
  const button = within(warning).getByRole("button", { name: "Ask Owners for access" });

  fireEvent.click(button);
  await waitFor(() => expect(button).toBeDisabled());
  answer(ASKED);

  expect(await within(warning).findByText("We emailed the Owners. Add Scout once they have access.")).toBeVisible();
});

// fails if: a session that ended while asking is not handed to sign-in, or says nothing (#959)
it("a request answered with an ended session signs the person out and says so", async () => {
  let signedOut = 0;
  const [bea] = MEMBERS;
  const api = renderRoom(
    {
      "/api/agents": CATALOG,
      [SCOUT_ENTRY]: { status: 200, body: { missingAccess: [lacking(bea)] } },
      [ACCESS_REQUESTS]: {
        status: 401,
        body: { type: "about:blank", status: 401, code: "unauthenticated", title: "Sign in" },
      },
    },
    () => {
      signedOut += 1;
    },
  );
  const step = await openAgentsStep(api);
  fireEvent.click(within(step).getByRole("checkbox", { name: "Scout" }));
  const warning = await within(step).findByRole("status", { name: "Scout can't join" });

  fireEvent.click(within(warning).getByRole("button", { name: "Ask Owners for access" }));

  expect(await within(step).findByRole("alert")).toHaveTextContent("Your session ended.");
  expect(signedOut).toBe(1);
});

// fails if: a request for one agent left without an answer lends its eventId to the same member for another agent,
// which the API would take as a resend of the first and email nobody about the second (#959)
it("a member asked for two agents gets a request of their own for each", async () => {
  const [bea] = MEMBERS;
  const warned = { status: 200, body: { missingAccess: [lacking(bea)] } };
  const api = renderRoom({
    "/api/agents": CATALOG,
    [SCOUT_ENTRY]: warned,
    [`/api/rooms/${ROOM_ID}/agents/${ATLAS}/entry`]: warned,
    [ACCESS_REQUESTS]: [new TypeError("Failed to fetch"), ASKED],
  });
  const step = await openAgentsStep(api);
  fireEvent.click(within(step).getByRole("checkbox", { name: "Scout" }));
  const scout = await within(step).findByRole("status", { name: "Scout can't join" });
  fireEvent.click(within(scout).getByRole("button", { name: "Ask Owners for access" }));
  await within(step).findByRole("alert");
  fireEvent.click(within(step).getByRole("checkbox", { name: "Atlas" }));
  const atlas = await within(step).findByRole("status", { name: "Atlas can't join" });

  fireEvent.click(within(atlas).getByRole("button", { name: "Ask Owners for access" }));

  expect(await within(atlas).findByText("We emailed the Owners. Add Atlas once they have access.")).toBeVisible();
  const [forScout, forAtlas] = api.bodies.map((body) => RequestAccessBody.parse(body));
  expect([forScout?.agentId, forAtlas?.agentId]).toEqual([SCOUT, ATLAS]);
  expect(forAtlas?.eventId).not.toBe(forScout?.eventId);
});
