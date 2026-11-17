import { ChangeRoleBody, InviteBody } from "@agora/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "@/testing/render-app.tsx";
import { writes } from "@/testing/requests.ts";
import { openSidebarArea } from "@/testing/sidebar-area.ts";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const BRUNO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const CARLA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const DIEGO = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";
const FABIO_INVITE = "invite_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const GABRIELA_INVITE = "invite_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";

type Person = {
  userId: string;
  name: string;
  email: string;
  role: "owner" | "member";
  canCreateAgents: boolean;
  allowedToCreateAgents: boolean;
};
const ada: Person = {
  userId: USER.id,
  name: USER.name,
  email: USER.email,
  role: "owner",
  canCreateAgents: true,
  allowedToCreateAgents: true,
};
const bruno: Person = {
  userId: BRUNO,
  name: "Bruno Lima",
  email: "bruno@acme.com",
  role: "owner",
  canCreateAgents: true,
  allowedToCreateAgents: true,
};
const carla: Person = {
  userId: CARLA,
  name: "Carla Dias",
  email: "carla@acme.com",
  role: "member",
  canCreateAgents: true,
  allowedToCreateAgents: true,
};
const diego: Person = {
  userId: DIEGO,
  name: "Diego Rocha",
  email: "diego@acme.com",
  role: "member",
  canCreateAgents: false,
  allowedToCreateAgents: false,
};

/** An invite last sent `sentDaysAgo` days ago (and an hour), so it expires 7 days after that. */
const invite = (id: string, email: string, inviterName: string, sentDaysAgo: number) => {
  const expiresAt = Date.now() - sentDaysAgo * DAY - HOUR + 7 * DAY;
  return {
    id,
    email,
    status: expiresAt > Date.now() ? "pending" : "expired",
    expiresAt: new Date(expiresAt).toISOString(),
    inviterName,
  };
};
const fabio = invite(FABIO_INVITE, "fabio@acme.com", "Ada Lovelace", 2);
const gabriela = invite(GABRIELA_INVITE, "gabriela@partner.com", "Bruno Lima", 9);

const list = (members: Person[], invites: ReturnType<typeof invite>[] = []) => ({
  status: 200,
  body: { members, invites },
});
const ACME = list([ada, bruno, carla, diego], [fabio, gabriela]);
const refused = (status: number, code: string, title: string) => ({
  status,
  body: { type: "about:blank", title, status, code },
});
const sent = (sentInvite: ReturnType<typeof invite>, extra: { resent?: boolean; link?: string | null } = {}) => ({
  status: extra.resent ? 200 : 201,
  body: { invite: sentInvite, resent: extra.resent ?? false, emailSent: !extra.link, link: extra.link ?? null },
});

const MEMBERS = "/api/members";
const UNAUTHENTICATED = {
  status: 401,
  body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
};
const PATH = "/manage/people";

const peopleList = () => screen.findByRole("list", { name: "People" });
const rowOf = async (name: string) => within(await peopleList()).getByRole("listitem", { name });
const inviteRowOf = async (email: string) =>
  within(await screen.findByRole("list", { name: "Pending invites" })).getByRole("listitem", { name: email });

/** Opens the menu of a row and returns the text of its items. */
async function openActions(row: HTMLElement, name: string) {
  fireEvent.keyDown(within(row).getByRole("button", { name: `Actions for ${name}` }), { key: "Enter" });
  return (await screen.findAllByRole("menuitem")).map((item) => item.textContent ?? "");
}
const choose = (item: string) => fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(`^${item}`) }));

// fails if: People has no search as Library's lists do, or it does not narrow the people to the name or email typed
// and the invites to the email typed (#433)
it("searching People narrows the people to the name or email typed, and the invites to the email", async () => {
  renderApp({ "/api/me": SIGNED_IN, [MEMBERS]: ACME }, PATH);
  await peopleList();

  // A part of the name alone, with spaces and capitals as typed.
  fireEvent.change(screen.getByRole("searchbox", { name: "Search people" }), { target: { value: " ROCHA " } });

  expect(
    within(await peopleList())
      .getAllByRole("listitem")
      .map((row) => row.getAttribute("aria-label")),
  ).toEqual(["Diego Rocha"]);
  expect(screen.queryByRole("list", { name: "Pending invites" })).toBeNull();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search people" }), { target: { value: "partner.com" } });
  expect(
    within(screen.getByRole("list", { name: "Pending invites" }))
      .getAllByRole("listitem")
      .map((row) => row.getAttribute("aria-label")),
  ).toEqual(["gabriela@partner.com"]);
});

// fails if: People's list that fails to load does not say so as Library's lists do, with Try again (#433, #452)
it("People that fails to load says Couldn’t load people, and Try again reads it again", async () => {
  renderApp({ "/api/me": SIGNED_IN, [MEMBERS]: [{ status: 503, body: {} }, ACME] }, PATH);

  expect(await screen.findByRole("heading", { name: "Couldn’t load people" })).toBeVisible();
  // Said once, in the list's place, not again above it.
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Invite people" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await peopleList()).toBeVisible();
  expect(screen.getByRole("button", { name: "Invite people" })).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: a change from the menu that fails says nothing above the lists, or takes the lists away (#433)
it("a change from the menu that fails says why above the lists, which stay", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      [MEMBERS]: ACME,
      [`PUT ${MEMBERS}/${DIEGO}/agent-permission`]: { status: 503, body: {} },
    },
    PATH,
  );

  await openActions(await rowOf("Diego Rocha"), "Diego Rocha");
  choose("Allow creating agents");

  expect(await screen.findByRole("alert")).not.toHaveTextContent("Couldn’t load people");
  expect(await peopleList()).toBeVisible();
});

// fails if: coming back to People waits for its list again, or does not read it again behind the list shown (#476)
it("coming back to People shows its list at once, and reads it again behind it", async () => {
  const again = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: [ACME, again.promise],
      "/api/rooms/all": { status: 200, body: { rooms: [] } },
    },
    PATH,
  );
  await rowOf("Bruno Lima");
  fireEvent.click(within(sidebar()).getByRole("link", { name: "All Rooms" }));
  await screen.findByRole("heading", { level: 1, name: "All rooms" });

  fireEvent.click(within(sidebar()).getByRole("link", { name: "People" }));

  expect(
    within(screen.getByRole("list", { name: "People" })).getByRole("listitem", { name: "Bruno Lima" }),
  ).toBeVisible();
  expect(screen.queryByRole("status", { name: "Loading people" })).toBeNull();
  await act(async () => again.resolve(list([ada])));
  await waitFor(() => expect(screen.queryByRole("listitem", { name: "Bruno Lima" })).toBeNull());
  expect(api.requests.filter((request) => request === `GET ${MEMBERS}`)).toHaveLength(2);
});

// fails if: an Owner cannot reach People from Work, or the page misses a person, a role, the agents badge or an invite
it("an Owner opens Manage from Work and sees the people, their roles, who creates agents and the pending invites", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [MEMBERS]: ACME });

  await screen.findByRole("list", { name: "Rooms" });
  await openSidebarArea("Manage");

  await peopleList();
  expect(screen.queryByRole("heading", { name: "People", level: 1 })).toBeVisible();
  expect(screen.getByText("People in Acme and the invites waiting for an answer.")).toBeVisible();
  expect(window.location.pathname).toBe(PATH);
  expect(screen.queryByText("Members", { exact: true })).toBeNull();
  expect(within(sidebar()).getByRole("link", { name: "People" })).toHaveAttribute("aria-current", "page");
  expect(
    within(await peopleList())
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    "ALAda Lovelace (you)ada@example.comOwnerCan create agents",
    "BLBruno Limabruno@acme.comOwnerCan create agents",
    "CDCarla Diascarla@acme.comMemberCan create agents",
    "DRDiego Rochadiego@acme.comMember",
  ]);
  expect(
    within(screen.getByRole("list", { name: "Pending invites" }))
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    "fabio@acme.comInvited by Ada Lovelace · 2 days agoMemberExpires in 5 days",
    "gabriela@partner.comInvited by Bruno Lima · 9 days agoMemberExpired",
  ]);
});

// fails if: a saved Members address remains in the address bar, loses its query/fragment, or adds a history entry.
it.each([
  { path: "/manage/members", popstate: false },
  { path: "/manage/members/", popstate: false },
  { path: "/manage/members", popstate: true },
])("the old $path address opens People (popstate=$popstate)", async ({ path, popstate }) => {
  const saved = `${path}?source=bookmark#invites`;
  window.history.replaceState(null, "", popstate ? "/manage/people" : saved);
  let length = window.history.length;
  const { container } = renderApp({ "/api/me": SIGNED_IN, [MEMBERS]: ACME }, popstate ? PATH : saved);
  await peopleList();
  if (popstate) {
    window.history.pushState(null, "", saved);
    length = window.history.length;
    act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  }

  await waitFor(() => expect(window.location.pathname).toBe("/manage/people"));
  expect(window.location.search).toBe("?source=bookmark");
  expect(window.location.hash).toBe("#invites");
  expect(window.history.length).toBe(length);
  expect(within(container).getByRole("heading", { name: "People", level: 1 })).toBeVisible();
  expect(within(sidebar()).getByRole("link", { name: "People" })).toHaveAttribute("aria-current", "page");
});

// fails if: a member sees Manage, or reaches People or its data at either the current or saved address.
it.each(["/manage/people", "/manage/members"])(
  "a member at %s gets Work without asking for the people",
  async (path) => {
    const { api } = renderApp(
      {
        "/api/me": { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } },
        "/api/rooms": NO_ROOMS,
      },
      path,
    );

    expect(await screen.findByRole("button", { name: "Work" })).toHaveAttribute("aria-current", "page");
    expect(within(sidebar()).queryByRole("button", { name: "Manage" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "People" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Invite people" })).toBeNull();
    expect(api.requests).not.toContain(`GET ${MEMBERS}`);
  },
);

// fails if: the menus offer the wrong actions for a member, a member who creates agents, an Owner or an invite
// One menu per case: the four in one test took over 2.5 s with the machine under load (#187).
it.each([
  {
    row: "a member",
    name: "Diego Rocha",
    find: rowOf,
    actions: ["Make owner", "Make manager", "Allow creating agents", "Remove from workspace"],
  },
  {
    row: "a member who creates agents",
    name: "Carla Dias",
    find: rowOf,
    actions: ["Make owner", "Make manager", "Stop allowing creating agents", "Remove from workspace"],
  },
  {
    row: "an Owner",
    name: "Bruno Lima",
    find: rowOf,
    actions: ["Change to manager", "Change to member", "Remove from workspace"],
  },
  { row: "an invite", name: "fabio@acme.com", find: inviteRowOf, actions: ["Resend invite", "Revoke invite"] },
])("the menu on the row of $row offers the actions that fit it", async ({ name, find, actions }) => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [MEMBERS]: ACME }, PATH);

  expect(await openActions(await find(name), name)).toEqual(actions);
});

// fails if: the only Owner can try to stop being one or to leave, or is not told why not
it("the only Owner's own menu has the changes of role and Leave workspace turned off, each saying why", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [MEMBERS]: list([ada, diego]) }, PATH);

  expect(await openActions(await rowOf("Ada Lovelace (you)"), "Ada Lovelace (you)")).toEqual([
    "Change to managerAcme needs at least one Owner. Make someone else an Owner first.",
    "Change to memberAcme needs at least one Owner. Make someone else an Owner first.",
    "Leave workspaceYou're the only Owner of Acme.",
  ]);
  for (const item of screen.getAllByRole("menuitem")) expect(item).toHaveAttribute("aria-disabled", "true");
});

// fails if: Make owner does not ask first, does not call the API, or the row keeps the old role
it("Make owner asks to confirm, promotes the person and the row shows Owner", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME,
      [`PUT ${MEMBERS}/${DIEGO}/role`]: {
        status: 200,
        body: { ...diego, role: "owner", canCreateAgents: true, allowedToCreateAgents: false },
      },
    },
    PATH,
  );
  await openActions(await rowOf("Diego Rocha"), "Diego Rocha");
  choose("Make owner");

  const dialog = await screen.findByRole("dialog", { name: "Make Diego Rocha an Owner?" });
  expect(dialog).toHaveTextContent(
    "Owners invite and remove people, decide who can create agents, and will see every Room in Acme.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Make owner" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await rowOf("Diego Rocha")).toHaveTextContent("DRDiego Rochadiego@acme.comOwnerCan create agents");
  expect(ChangeRoleBody.parse(api.bodies.at(-1))).toEqual({ role: "owner" });
});

// fails if: the refusal of leaving the workspace without an Owner is swallowed, or the role changes anyway
it("Change to member refused as the last Owner says why in the dialog and keeps the role", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME,
      [`PUT ${MEMBERS}/${BRUNO}/role`]: refused(409, "last_owner", "The workspace needs at least one Owner"),
    },
    PATH,
  );
  await openActions(await rowOf("Bruno Lima"), "Bruno Lima");
  choose("Change to member");

  const dialog = await screen.findByRole("alertdialog", { name: "Change Bruno Lima to Member?" });
  expect(dialog).toHaveTextContent("Bruno will no longer invite or remove people, or see every Room in Acme.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Change to member" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Acme needs at least one Owner, and Bruno is the only one left.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(await rowOf("Bruno Lima")).toHaveTextContent("Owner");
});

// fails if: Change to member sends another role, does not call the API, or the row keeps Owner
it("Change to member asks to confirm, sends the Member role and the row shows Member", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME,
      [`PUT ${MEMBERS}/${BRUNO}/role`]: { status: 200, body: { ...bruno, role: "member" } },
    },
    PATH,
  );
  await openActions(await rowOf("Bruno Lima"), "Bruno Lima");
  choose("Change to member");

  const dialog = await screen.findByRole("alertdialog", { name: "Change Bruno Lima to Member?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Change to member" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(await rowOf("Bruno Lima")).toHaveTextContent("BLBruno Limabruno@acme.comMemberCan create agents");
  expect(api.requests).toContain(`PUT ${MEMBERS}/${BRUNO}/role`);
  expect(ChangeRoleBody.parse(api.bodies.at(-1))).toEqual({ role: "member" });
});

// fails if: an Owner who changes themself to Member keeps seeing Manage and the Owner's actions
it("an Owner who changes themself to Member is taken to Work, without Manage", async () => {
  window.history.replaceState(null, "", PATH);
  const { api } = renderApp(
    {
      "/api/me": [SIGNED_IN, { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } }],
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME,
      [`PUT ${MEMBERS}/${USER.id}/role`]: { status: 200, body: { ...ada, role: "member" } },
    },
    PATH,
  );
  await openActions(await rowOf("Ada Lovelace (you)"), "Ada Lovelace (you)");
  choose("Change to member");

  const dialog = await screen.findByRole("alertdialog", { name: "Change Ada Lovelace to Member?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Change to member" }));

  expect(await screen.findByRole("button", { name: "Work" })).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("heading", { name: "People" })).toBeNull();
  expect(within(sidebar()).queryByRole("button", { name: "Manage" })).toBeNull();
  expect(ChangeRoleBody.parse(api.bodies.at(-1))).toEqual({ role: "member" });
  // #474: Work's shell takes them to its home.
  expect(window.location.pathname).toBe("/");
});

// fails if: Allow creating agents asks to confirm, does not call the API, or the badge does not follow
it("Allow and Stop allowing creating agents act at once and the badge follows", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME,
      [`PUT ${MEMBERS}/${DIEGO}/agent-permission`]: {
        status: 200,
        body: { ...diego, canCreateAgents: true, allowedToCreateAgents: true },
      },
      [`PUT ${MEMBERS}/${CARLA}/agent-permission`]: {
        status: 200,
        body: { ...carla, canCreateAgents: false, allowedToCreateAgents: false },
      },
    },
    PATH,
  );

  await openActions(await rowOf("Diego Rocha"), "Diego Rocha");
  choose("Allow creating agents");
  await waitFor(async () => expect(await rowOf("Diego Rocha")).toHaveTextContent("Can create agents"));
  await openActions(await rowOf("Carla Dias"), "Carla Dias");
  choose("Stop allowing creating agents");
  await waitFor(async () => expect(await rowOf("Carla Dias")).not.toHaveTextContent("Can create agents"));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.bodies).toEqual([{ allowed: true }, { allowed: false }]);
});

// fails if: the badge follows the per-person permission instead of the workspace's rule, or the menu follows the
// badge instead of the permission (#1115)
it("under Everyone, a member who was not allowed shows Can create agents and the menu still offers to allow it", async () => {
  const everyone = { ...diego, canCreateAgents: true, allowedToCreateAgents: false };
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [MEMBERS]: list([ada, everyone]) }, PATH);

  expect(await rowOf("Diego Rocha")).toHaveTextContent("Can create agents");
  expect(await openActions(await rowOf("Diego Rocha"), "Diego Rocha")).toEqual([
    "Make owner",
    "Make manager",
    "Allow creating agents",
    "Remove from workspace",
  ]);
});

// fails if: removing does not ask first, or the person stays in the list
it("Remove from workspace asks to confirm and takes the person out of the list", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME,
      [`DELETE ${MEMBERS}/${DIEGO}`]: { status: 204, body: null },
    },
    PATH,
  );
  await openActions(await rowOf("Diego Rocha"), "Diego Rocha");
  choose("Remove from workspace");

  const dialog = await screen.findByRole("alertdialog", { name: "Remove Diego Rocha from Acme?" });
  expect(dialog).toHaveTextContent(
    "Diego loses access to Acme and its Rooms right away and is signed out of it. You can invite Diego again later.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(within(await peopleList()).queryByRole("listitem", { name: "Diego Rocha" })).toBeNull();
  expect(api.requests).toContain(`DELETE ${MEMBERS}/${DIEGO}`);
});

// fails if: resending does not renew the invite on the row, or revoking does not ask first and take it out
it("Resend invite renews the row at once; Revoke invite asks to confirm and takes it out", async () => {
  const renewed = { ...invite(GABRIELA_INVITE, "gabriela@partner.com", "Ada Lovelace", 0) };
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME,
      [`POST /api/invites/${GABRIELA_INVITE}/resend`]: sent(
        { ...renewed, expiresAt: new Date(Date.now() + 7 * DAY).toISOString() },
        { resent: true },
      ),
      [`POST /api/invites/${FABIO_INVITE}/revoke`]: { status: 204, body: null },
    },
    PATH,
  );

  await openActions(await inviteRowOf("gabriela@partner.com"), "gabriela@partner.com");
  choose("Resend invite");
  await waitFor(async () =>
    expect(await inviteRowOf("gabriela@partner.com")).toHaveTextContent(
      "gabriela@partner.comSent again by Ada Lovelace · just nowMemberExpires in 7 days",
    ),
  );

  await openActions(await inviteRowOf("fabio@acme.com"), "fabio@acme.com");
  choose("Revoke invite");
  const dialog = await screen.findByRole("alertdialog", { name: "Revoke the invite to fabio@acme.com?" });
  expect(dialog).toHaveTextContent(
    "The link in the email stops working right away. You can invite this email again later.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Revoke invite" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.queryByRole("listitem", { name: "fabio@acme.com" })).toBeNull();
  expect(await inviteRowOf("gabriela@partner.com")).toBeVisible();
});

// fails if: a resent invite whose email did not go out leaves the Owner without its new link
it("Resend invite whose email was not sent shows the new link to copy", async () => {
  const link = "http://web.test/invite#token=renewed";
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME,
      [`POST /api/invites/${FABIO_INVITE}/resend`]: sent(invite(FABIO_INVITE, "fabio@acme.com", "Ada Lovelace", 0), {
        resent: true,
        link,
      }),
    },
    PATH,
  );

  await openActions(await inviteRowOf("fabio@acme.com"), "fabio@acme.com");
  choose("Resend invite");

  const linkDialog = await screen.findByRole("dialog", { name: "Share the invite link" });
  expect(linkDialog).toHaveTextContent("The email to fabio@acme.com wasn't sent. Send this link another way.");
  expect(within(linkDialog).getByRole("textbox", { name: "Invite link for fabio@acme.com" })).toHaveValue(link);
  fireEvent.click(within(linkDialog).getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await inviteRowOf("fabio@acme.com")).toHaveTextContent("Sent again by Ada Lovelace · just now");
});

/** Types into the Emails field of the invite dialog and leaves it, so the last address becomes a chip. */
function typeEmails(dialog: HTMLElement, text: string) {
  const field = within(dialog).getByRole("textbox", { name: "Emails" });
  fireEvent.change(field, { target: { value: text } });
  fireEvent.blur(field);
}

// fails if: the dialog sends addresses it should refuse, does not say why, or does not count the invites
it("Invite people turns what is typed into emails, refuses people already in Acme and incomplete addresses, and warns about pending invites", async () => {
  const { api } = renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [MEMBERS]: ACME }, PATH);
  await peopleList();
  fireEvent.click(screen.getByRole("button", { name: "Invite people" }));
  const dialog = await screen.findByRole("dialog", { name: "Invite people" });
  expect(dialog).toHaveTextContent("They get an email with a link to join Acme. The link expires in 7 days.");
  expect(dialog).toHaveTextContent("Separate emails with commas or spaces.");

  typeEmails(dialog, "helena@acme.com, Bruno@acme.com fabio@acme.com igor@acme");

  expect(
    within(within(dialog).getByRole("list", { name: "Emails to invite" }))
      .getAllByRole("listitem")
      .map((chip) => chip.textContent),
  ).toEqual(["helena@acme.com", "bruno@acme.com", "fabio@acme.com", "igor@acme"]);
  expect(dialog).toHaveTextContent("bruno@acme.com is already in Acme.");
  expect(dialog).toHaveTextContent("igor@acme isn't a full email address.");
  expect(dialog).toHaveTextContent(
    "fabio@acme.com already has a pending invite. It will be sent again with a new link.",
  );
  expect(within(dialog).getByRole("alert")).toHaveTextContent("Remove 2 emails to send the invites.");
  expect(within(dialog).getByRole("button", { name: "Send 2 invites" })).toBeDisabled();
  expect(writes(api.requests)).toEqual([]);
});

// fails if: the chosen emails are not each invited, the list does not show them, or the dialog stays open
it("Send invites invites each email, closes the dialog and the new invites appear in the list", async () => {
  const helena = invite("invite_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e3", "helena@acme.com", "Ada Lovelace", 0);
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: [ACME, list([ada, bruno, carla, diego], [helena, fabio, gabriela])],
      "POST /api/invites": [sent(helena), sent(fabio, { resent: true })],
    },
    PATH,
  );
  await peopleList();
  fireEvent.click(screen.getByRole("button", { name: "Invite people" }));
  const dialog = await screen.findByRole("dialog", { name: "Invite people" });

  typeEmails(dialog, "helena@acme.com fabio@acme.com bruno@acme.com");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove bruno@acme.com" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Send 2 invites" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await inviteRowOf("helena@acme.com")).toBeVisible();
  expect(api.bodies.map((body) => InviteBody.parse(body))).toEqual([
    { email: "helena@acme.com" },
    { email: "fabio@acme.com" },
  ]);
});

// fails if: a failed send loses the emails or does not say so
it("when the invites could not be sent, the dialog says so and keeps the emails to try again", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME,
      "POST /api/invites": new TypeError("Failed to fetch"),
    },
    PATH,
  );
  await peopleList();
  fireEvent.click(screen.getByRole("button", { name: "Invite people" }));
  const dialog = await screen.findByRole("dialog", { name: "Invite people" });

  typeEmails(dialog, "helena@acme.com");
  fireEvent.click(within(dialog).getByRole("button", { name: "Send 1 invite" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "The invites weren't sent. Check your connection and try again.",
  );
  expect(within(dialog).getByRole("list", { name: "Emails to invite" })).toHaveTextContent("helena@acme.com");
  expect(within(dialog).getByRole("button", { name: "Send 1 invite" })).toBeEnabled();
});

// fails if: an invite whose email did not go out leaves the Owner without its link
it("an invite whose email was not sent shows its link to copy instead of closing the dialog", async () => {
  const helena = invite("invite_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e3", "helena@acme.com", "Ada Lovelace", 0);
  const link = "http://web.test/invite#token=abc";
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: [ACME, list([ada, bruno, carla, diego], [helena, fabio, gabriela])],
      "POST /api/invites": sent(helena, { link }),
    },
    PATH,
  );
  await peopleList();
  fireEvent.click(screen.getByRole("button", { name: "Invite people" }));
  const dialog = await screen.findByRole("dialog", { name: "Invite people" });

  typeEmails(dialog, "helena@acme.com");
  fireEvent.click(within(dialog).getByRole("button", { name: "Send 1 invite" }));

  const linkDialog = await screen.findByRole("dialog", { name: "Share the invite link" });
  expect(linkDialog).toHaveTextContent("The email to helena@acme.com wasn't sent. Send this link another way.");
  expect(within(linkDialog).getByRole("textbox", { name: "Invite link for helena@acme.com" })).toHaveValue(link);
  fireEvent.click(within(linkDialog).getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await inviteRowOf("helena@acme.com")).toBeVisible();
});

// fails if: when one invite of a batch fails, the links of the invites already made are lost
it("when one invite of a batch fails, the links already made are shown and the failed email stays to try again", async () => {
  const helena = invite("invite_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e3", "helena@acme.com", "Ada Lovelace", 0);
  const link = "http://web.test/invite#token=helena";
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: [ACME, list([ada, bruno, carla, diego], [helena, fabio, gabriela])],
      "POST /api/invites": [sent(helena, { link }), new TypeError("Failed to fetch")],
    },
    PATH,
  );
  await peopleList();
  fireEvent.click(screen.getByRole("button", { name: "Invite people" }));
  const dialog = await screen.findByRole("dialog", { name: "Invite people" });

  typeEmails(dialog, "helena@acme.com igor@acme.com");
  fireEvent.click(within(dialog).getByRole("button", { name: "Send 2 invites" }));

  const linkDialog = await screen.findByRole("dialog", { name: "Share the invite link" });
  expect(within(linkDialog).getByRole("textbox", { name: "Invite link for helena@acme.com" })).toHaveValue(link);
  fireEvent.click(within(linkDialog).getByRole("button", { name: "Done" }));

  const again = await screen.findByRole("dialog", { name: "Invite people" });
  expect(within(again).getByRole("alert")).toHaveTextContent(
    "The invites weren't sent. Check your connection and try again.",
  );
  expect(
    within(within(again).getByRole("list", { name: "Emails to invite" }))
      .getAllByRole("listitem")
      .map((chip) => chip.textContent),
  ).toEqual(["igor@acme.com"]);
});

// fails if: the Owner leaves the list for Work without the sidebar's Work button
it("Work in the sidebar goes back to Work from Members", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": NO_ROOMS, [MEMBERS]: ACME }, PATH);
  await peopleList();

  await openSidebarArea("Work");

  expect(await screen.findByText("No Rooms yet", { selector: "p.text-xs" })).toBeVisible();
  expect(window.location.pathname).toBe("/");
});

// fails if: Library in the sidebar of Manage does not lead to Library → Agents
it("Library in the sidebar goes from Members to Agents", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME,
      "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
      "/api/agents/models": { status: 200, body: { models: [] } },
    },
    PATH,
  );
  await peopleList();

  await openSidebarArea("Library");

  expect(await screen.findByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/agents");
  expect(within(sidebar()).getByRole("button", { name: "Library" })).toHaveAttribute("aria-current", "page");
});

// fails if: an Owner with another Owner beside them cannot leave, leaving does not ask first, or the page stays
it("an Owner who is not the only one leaves the workspace after confirming, and the session is read again", async () => {
  const { api } = renderApp(
    {
      "/api/me": [SIGNED_IN, UNAUTHENTICATED],
      "/api/rooms": NO_ROOMS,
      [MEMBERS]: ACME,
      [`DELETE ${MEMBERS}/${USER.id}`]: { status: 204, body: null },
    },
    PATH,
  );
  expect(await openActions(await rowOf("Ada Lovelace (you)"), "Ada Lovelace (you)")).toEqual([
    "Change to manager",
    "Change to member",
    "Leave workspace",
  ]);
  choose("Leave workspace");

  const dialog = await screen.findByRole("alertdialog", { name: "Leave Acme?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Leave workspace" }));

  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible();
  expect(api.requests).toContain(`DELETE ${MEMBERS}/${USER.id}`);
  // #474: Work's shell goes home and has the session read again.
  expect(api.requests.filter((request) => request === "GET /api/me")).toHaveLength(2);
  expect(window.location.pathname).toBe("/");
});

// #961 (ADR-0105, ADR-0107): Manage → People → Groups, for Owners and Managers.

const SALES = "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const DESIGN = "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2";

const groupPerson = (userId: string, name: string, role: "owner" | "manager" | "member") => ({
  userId,
  name,
  email: `${name.split(" ")[0]?.toLowerCase()}@acme.com`,
  role,
  canCreateAgents: false,
  allowedToCreateAgents: false,
});
const PEOPLE = {
  status: 200,
  body: {
    members: [
      groupPerson(USER.id, USER.name, "owner"),
      groupPerson(BRUNO, "Bruno Lima", "manager"),
      groupPerson(DIEGO, "Diego Rocha", "member"),
    ],
    invites: [],
  },
};
const group = (id: string, name: string, members: Array<{ id: string; name: string }>) => ({
  id,
  name,
  createdAt: "2026-11-07T10:00:00.000Z",
  members,
});
const sales = group(SALES, "Sales", [
  { id: BRUNO, name: "Bruno Lima" },
  { id: DIEGO, name: "Diego Rocha" },
]);
const design = group(DESIGN, "Design", []);
const GROUPS = { status: 200, body: { groups: [sales, design] } };

const AS_MANAGER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "manager" } } };
const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };

function renderGroups(routes: Parameters<typeof renderApp>[0], me = SIGNED_IN) {
  return renderApp({ "/api/me": me, "/api/rooms": NO_ROOMS, "/api/members": PEOPLE, ...routes }, PATH);
}

async function openGroupsTab() {
  const tab = await screen.findByRole("tab", { name: "Groups" });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
}

const groupNames = async () =>
  within(await screen.findByRole("list", { name: "Groups" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

// fails if: the Groups tab is missing, asks for the groups before it opens, or a group does not say who is in it
it.each([
  { role: "an Owner", me: SIGNED_IN },
  { role: "a Manager", me: AS_MANAGER },
])("$role finds the groups of the workspace in People's Groups tab, with who is in each", async ({ me }) => {
  const { api } = renderGroups({ "/api/groups": GROUPS }, me);
  await screen.findByRole("list", { name: "People" });
  expect(api.requests).not.toContain("GET /api/groups");

  await openGroupsTab();

  expect(await groupNames()).toEqual(["Sales", "Design"]);
  expect(screen.getByRole("listitem", { name: "Sales" })).toHaveTextContent("2 people · Bruno Lima and Diego Rocha");
  expect(screen.getByRole("listitem", { name: "Design" })).toHaveTextContent("No people yet");
  expect(screen.getByRole("button", { name: "New group" })).toBeEnabled();
});

// fails if: a member reaches People or the groups, which only Owners and Managers manage
it("a member at People gets Work and the groups are never asked for", async () => {
  const { api } = renderApp({ "/api/me": AS_MEMBER, "/api/rooms": NO_ROOMS }, PATH);

  expect(await screen.findByRole("button", { name: "Work" })).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("tab", { name: "Groups" })).toBeNull();
  expect(api.requests).not.toContain("GET /api/groups");
});

async function openTab(name: string) {
  const tab = await screen.findByRole("tab", { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
}

// fails if: after a change of who is in a group, People keeps showing who could create agents before it (#1115)
it("taking a person out of a group in Groups and going back to People shows them without Can create agents", async () => {
  const inSales = { ...groupPerson(DIEGO, "Diego Rocha", "member"), canCreateAgents: true };
  const people = (diego: typeof inSales) => ({
    status: 200,
    body: { members: [{ ...groupPerson(USER.id, USER.name, "owner"), canCreateAgents: true }, diego], invites: [] },
  });
  const salesWithDiego = group(SALES, "Sales", [{ id: DIEGO, name: "Diego Rocha" }]);
  const { api } = renderGroups({
    "/api/members": [people(inSales), people({ ...inSales, canCreateAgents: false })],
    "/api/groups": [
      { status: 200, body: { groups: [salesWithDiego] } },
      { status: 200, body: { groups: [group(SALES, "Sales", [])] } },
    ],
    [`DELETE /api/groups/${SALES}/members/${DIEGO}`]: { status: 204, body: null },
  });
  expect(await rowOf("Diego Rocha")).toHaveTextContent("Can create agents");

  await openTab("Groups");
  const row = within(await screen.findByRole("list", { name: "Groups" })).getByRole("listitem", { name: "Sales" });
  fireEvent.keyDown(within(row).getByRole("button", { name: "Actions for Sales" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Manage people" }));
  const dialog = await screen.findByRole("dialog", { name: "People in Sales" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Diego Rocha/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await openTab("People");

  await waitFor(async () => expect(await rowOf("Diego Rocha")).not.toHaveTextContent("Can create agents"));
  expect(api.requests.filter((request) => request === "GET /api/members")).toHaveLength(2);
});
