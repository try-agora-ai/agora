import type { SkillResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { AGENTS_PATH, routeOf } from "@/lib/route.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { WORKSPACE } from "@/testing/web-fixtures.ts";
import { skillsPageOf } from "./skills-area.tsx";
import { SkillsLibrary } from "./skills-library.tsx";

const skill = (id: string, name: string, overrides: Partial<SkillResponse> = {}): SkillResponse => ({
  id: `skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3${id}`,
  name,
  description: `${name} for agents`,
  whenToUse: "Use when asked.",
  instructions: "Be brief.",
  version: 1,
  archived: false,
  editedAt: "2026-10-31T09:00:00.000Z",
  tools: [],
  usedBy: [],
  origin: "workspace",
  ...overrides,
});

const RESEARCH = skill("d1", "Customer research", {
  usedBy: [{ id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1", name: "Atlas", archived: false }],
});
const OLD = skill("d2", "Old notes", { archived: true });

/** The list, with its editor open as its address would open it (#777). */
function List({ client, onOpen }: { client: ReturnType<typeof createApiClient>; onOpen: (id: string) => void }) {
  // #764: how the editor of a new Skill opens, With Metis or not; `null` while it is closed.
  const [creating, setCreating] = useState<boolean | null>(null);
  return (
    <SkillsLibrary
      client={client}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onOpen={onOpen}
      creating={creating !== null}
      withMetis={creating === true}
      onCreate={setCreating}
      onFromConversation={() => undefined}
      onCloseEditor={() => setCreating(null)}
    />
  );
}

function renderList(routes: Parameters<typeof fakeApiFetch>[0], onOpen: (id: string) => void = () => undefined) {
  const api = fakeApiFetch(routes);
  render(<List client={createApiClient({ fetch: api.fetch })} onOpen={onOpen} />);
  return api;
}

const rows = (list: string) =>
  within(screen.getByRole("list", { name: list }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

// fails if: an archived Skill shows in Workspace, the row leaves out how many agents use it, or the search ignores
// the description
it("lists the Workspace and Archived skills, with how many agents use each, and searches the description", async () => {
  renderList({ "/api/library/skills": { status: 200, body: { skills: [RESEARCH, OLD] } } });

  await waitFor(() => expect(rows("Workspace skills")).toEqual(["Customer research"]));
  expect(screen.getByRole("button", { name: "Customer research" })).toHaveAccessibleDescription(
    "Customer research for agents 1 agent",
  );
  fireEvent.change(screen.getByRole("searchbox", { name: "Search skills" }), { target: { value: "nothing" } });
  expect(screen.getByRole("heading", { name: "No matching skills" })).toBeInTheDocument();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search skills" }), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Archived" }));
  await waitFor(() => expect(rows("Archived skills")).toEqual(["Old notes"]));
});

// fails if: a workspace without Skills shows a list, or the count is missing
it("says there are no skills yet in an empty workspace", async () => {
  renderList({ "/api/library/skills": { status: 200, body: { skills: [] } } });

  expect(await screen.findByRole("heading", { name: "No skills yet" })).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("0 skills");
});

// fails if: the list shows nothing while it loads, or a failed reading has no way to try again
it("shows the loading state, then the error with Try again, which reads again", async () => {
  let answer: (reply: { status: number; body: unknown }) => void = () => undefined;
  const api = renderList({
    "/api/library/skills": [
      new Promise((resolve) => {
        answer = resolve;
      }),
      { status: 200, body: { skills: [RESEARCH] } },
    ],
  });

  expect(screen.getByRole("status", { name: "Loading skills" })).toBeInTheDocument();
  answer({ status: 503, body: {} });
  expect(await screen.findByRole("heading", { name: "Couldn’t load skills" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(rows("Workspace skills")).toEqual(["Customer research"]));
  expect(api.requests.filter((call) => call === "GET /api/library/skills")).toHaveLength(2);
});

// fails if: "Create skill" saves without the review, sends other fields than the ones typed, or does not open the Skill
it("creates a skill after reviewing it, and opens it", async () => {
  const opened: string[] = [];
  const api = renderList(
    {
      "/api/library/skills": { status: 200, body: { skills: [] } },
      "/api/library/tools": { status: 200, body: { tools: [] } },
      "POST /api/library/skills": { status: 201, body: RESEARCH },
    },
    (id) => opened.push(id),
  );

  fireEvent.pointerDown(await screen.findByRole("button", { name: "Create skill" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "From scratch" }));
  await screen.findByRole("dialog");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Customer research" } });
  fireEvent.change(screen.getByLabelText("When to use"), { target: { value: "Use when asked." } });
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Be brief." } });
  fireEvent.click(screen.getByRole("button", { name: "Review configuration" }));
  expect(await screen.findByRole("heading", { name: "Review skill" })).toBeInTheDocument();
  // ADR-0082: a Skill has no Collections, so the review names none.
  expect(screen.queryByText("Collections")).toBeNull();
  expect(api.bodies).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Create skill" }));

  await waitFor(() => expect(opened).toEqual([RESEARCH.id]));
  expect(api.bodies).toEqual([
    {
      name: "Customer research",
      description: "",
      whenToUse: "Use when asked.",
      instructions: "Be brief.",
      toolIds: [],
    },
  ]);
});

// fails if: Create skill is not a menu of From scratch and With Metis, or an item opens the editor the other way (#764)
it("Create skill opens a menu: From scratch opens the editor on Summary, With Metis on Metis", async () => {
  renderList({
    "/api/library/skills": { status: 200, body: { skills: [] } },
    "/api/library/tools": { status: 200, body: { tools: [] } },
  });
  const button = await screen.findByRole("button", { name: "Create skill" });
  expect(button).toHaveAttribute("aria-haspopup", "menu");

  fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
  const menu = await screen.findByRole("menu", { name: "Create skill" });
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual(["From scratch", "From conversation", "With Metis"]);
  expect(within(menu).getByText("Configure the skill yourself.")).toBeVisible();
  expect(within(menu).getByRole("menuitem", { name: "From scratch" })).toHaveAccessibleDescription(
    "Configure the skill yourself.",
  );
  expect(within(menu).getByRole("menuitem", { name: "With Metis" })).toHaveAccessibleDescription(
    "Draft with Metis in the editor, then review.",
  );
  expect(within(menu).getByText("Draft with Metis in the editor, then review.")).toBeVisible();
  fireEvent.click(within(menu).getByRole("menuitem", { name: "From scratch" }));
  expect(await screen.findByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "With Metis" }));
  expect(await screen.findByRole("tab", { name: "Metis" })).toHaveAttribute("aria-selected", "true");
});

// fails if: a member reaches Library → Skills, or the API is asked for them
it("a member gets Page not found at Library → Skills, without asking the API", () => {
  const api = fakeApiFetch({});
  const opened: string[] = [];
  render(
    skillsPageOf({
      route: routeOf("/library/skills"),
      workspace: { ...WORKSPACE, role: "member", canCreateSkills: false },
      client: createApiClient({ fetch: api.fetch }),
      failureText: () => "",
      onSignedOut: () => undefined,
      go: (path) => opened.push(path),
    }),
  );

  expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Create skill" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Go to Agents" }));
  expect(opened).toEqual([AGENTS_PATH]);
  expect(api.requests).toEqual([]);
});

// fails if: a member Governance lets create Skills (#996) gets Page not found instead of their Skills
it("a member Governance lets create Skills reaches Library → Skills", async () => {
  const api = fakeApiFetch({ "/api/library/skills": { status: 200, body: { skills: [] } } });
  render(
    skillsPageOf({
      route: routeOf("/library/skills"),
      workspace: { ...WORKSPACE, role: "member", canCreateSkills: true },
      client: createApiClient({ fetch: api.fetch }),
      failureText: () => "",
      onSignedOut: () => undefined,
      go: () => undefined,
    }),
  );

  await waitFor(() => expect(api.requests).toEqual(["GET /api/library/skills"]));
  expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();
});

// fails if: an address outside Library → Skills, even beside its editor's, gets a page of Skills (#777)
it.each(["/library/tools", "/library/agents/new", "/library/skills/skill_1/history"])(
  "%s is no page of Skills",
  (path) => {
    const page = skillsPageOf({
      route: routeOf(path),
      workspace: { ...WORKSPACE, role: "owner", canCreateSkills: true },
      client: createApiClient({ fetch: fakeApiFetch({}).fetch }),
      failureText: () => "",
      onSignedOut: () => undefined,
      go: () => undefined,
    });
    expect(page).toBeNull();
  },
);

// fails if: "Agora help" is not told apart as Agora's in the list, or a Skill of the workspace loses its count (#766)
it("lists Agora help as by Agora, and the workspace's Skills with their count of agents", async () => {
  const help = skill("f1", "Agora help", { origin: "agora", description: "How to use Agora." });
  renderList({ "/api/library/skills": { status: 200, body: { skills: [help, RESEARCH] } } });

  await waitFor(() => expect(rows("Workspace skills")).toEqual(["Agora help", "Customer research"]));
  expect(screen.getByRole("button", { name: "Agora help" })).toHaveAccessibleDescription("How to use Agora. By Agora");
  expect(screen.getByRole("button", { name: "Customer research" })).toHaveAccessibleDescription(
    "Customer research for agents 1 agent",
  );
});

// fails if: the menu, on closing, takes the focus back to Create skill, behind the editor that just took it, or closing
// the editor leaves the focus nowhere (#764)
it("With Metis leaves the focus in Metis's composer, and closing the editor brings it back to Create skill", async () => {
  renderList({
    "/api/library/skills": { status: 200, body: { skills: [] } },
    "/api/library/tools": { status: 200, body: { tools: [] } },
  });
  const button = await screen.findByRole("button", { name: "Create skill" });

  fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "With Metis" }));

  const metis = await screen.findByRole("region", { name: "Metis" });
  await waitFor(() => expect(within(metis).getByRole("textbox", { name: "Message" })).toHaveFocus());
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(within(metis).getByRole("textbox", { name: "Message" })).toHaveFocus();

  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(button).toHaveFocus());
});

// fails if: closing the menu without choosing opens the editor, or asks for it with no choice at all
it("closing the menu with Escape opens no editor", async () => {
  const asked: boolean[] = [];
  const fromConversation: true[] = [];
  const api = fakeApiFetch({ "/api/library/skills": { status: 200, body: { skills: [] } } });
  render(
    <SkillsLibrary
      client={createApiClient({ fetch: api.fetch })}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onOpen={() => undefined}
      creating={false}
      withMetis={false}
      onCreate={(withMetis) => asked.push(withMetis)}
      onFromConversation={() => fromConversation.push(true)}
      onCloseEditor={() => undefined}
    />,
  );
  const button = await screen.findByRole("button", { name: "Create skill" });

  fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
  fireEvent.keyDown(await screen.findByRole("menu", { name: "Create skill" }), { key: "Escape" });

  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(button).toHaveFocus());
  expect(asked).toEqual([]);
  expect(fromConversation).toEqual([]);
});

// fails if: From conversation opens the editor, or nothing (#848); From scratch stays as it was
it("From conversation leaves for the personal chat instead of opening the editor", async () => {
  const asked: boolean[] = [];
  const fromConversation: true[] = [];
  const api = fakeApiFetch({ "/api/library/skills": { status: 200, body: { skills: [] } } });
  render(
    <SkillsLibrary
      client={createApiClient({ fetch: api.fetch })}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onOpen={() => undefined}
      creating={false}
      withMetis={false}
      onCreate={(withMetis) => asked.push(withMetis)}
      onFromConversation={() => fromConversation.push(true)}
      onCloseEditor={() => undefined}
    />,
  );
  const button = await screen.findByRole("button", { name: "Create skill" });

  fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: /From conversation/ }));

  await waitFor(() => expect(fromConversation).toEqual([true]));
  expect(asked).toEqual([]);
});
