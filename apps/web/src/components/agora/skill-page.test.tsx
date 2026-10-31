import type { SkillResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { SkillPage } from "./skill-page.tsx";

const ID = "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const RESEARCH: SkillResponse = {
  id: ID,
  name: "Customer research",
  description: "Turns interviews into findings",
  whenToUse: "Use when the person asks about customer interviews.",
  instructions: "Quote the customer, then name the pattern.",
  version: 2,
  archived: false,
  editedAt: "2026-10-31T09:00:00.000Z",
  collections: [{ id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1", name: "Interviews" }],
  tools: [],
  usedBy: [{ id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1", name: "Atlas", archived: false }],
};

const INTERVIEWS = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  name: "Interviews",
  items: [],
  createdAt: "2026-10-30T09:00:00.000Z",
  canManage: true,
};

function renderPage(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch({
    [`/api/library/skills/${ID}`]: { status: 200, body: RESEARCH },
    // The Library still has the Skill's Collection, unless a test says otherwise.
    "/api/collections": { status: 200, body: { collections: [INTERVIEWS], canCreate: true } },
    ...routes,
  });
  render(
    <SkillPage
      client={createApiClient({ fetch: api.fetch })}
      skillId={ID}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onBack={() => undefined}
    />,
  );
  return api;
}

const openTab = (name: RegExp) => {
  fireEvent.mouseDown(screen.getByRole("tab", { name }));
  fireEvent.click(screen.getByRole("tab", { name }));
};

// fails if: the page leaves out when to use, the instructions or the Collections, or Used by does not name the agents
it("shows the skill's info and the agents that use it", async () => {
  renderPage({});

  expect(await screen.findByRole("heading", { name: "Customer research" })).toBeInTheDocument();
  expect(screen.getByText("Quote the customer, then name the pattern.")).toBeInTheDocument();
  expect(screen.getByText("Interviews")).toBeInTheDocument();
  openTab(/Used by · 1/);
  await waitFor(() =>
    expect(
      within(screen.getByRole("list", { name: "Agents using this skill" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Atlas"]),
  );
});

// fails if: an edit saves without the review, the review does not name who is affected, or the page keeps the old text
it("an edit is reviewed, naming the agents it reaches, before it is saved", async () => {
  const api = renderPage({
    "/api/library/tools": { status: 200, body: { tools: [] } },
    [`PUT /api/library/skills/${ID}`]: {
      status: 200,
      body: { ...RESEARCH, version: 3, instructions: "Answer with a table." },
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  expect(screen.getByRole("button", { name: "Review changes" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Answer with a table." } });
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  expect(await screen.findByRole("heading", { name: "Review skill changes" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Who is affected" }).nextElementSibling).toHaveTextContent("Atlas");
  expect(
    within(screen.getByRole("list", { name: "What changed" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["InstructionsUpdated"]);
  fireEvent.click(screen.getByRole("button", { name: "Update skill" }));

  expect(await screen.findByText("Answer with a table.")).toBeInTheDocument();
  expect(screen.getByText("Workspace skill · v3")).toBeInTheDocument();
  expect(api.bodies).toEqual([{ ...pick(RESEARCH), instructions: "Answer with a table." }]);
});

// fails if: archiving does not ask first, or does not say the agents keep it, or Restore does not bring it back
it("archives after a confirmation that says the agents keep using it, then restores", async () => {
  renderPage({
    [`POST /api/library/skills/${ID}/archive`]: { status: 200, body: { ...RESEARCH, archived: true } },
    [`POST /api/library/skills/${ID}/restore`]: { status: 200, body: RESEARCH },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Archive" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent("Atlas keep using it as it is now.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
  fireEvent.click(await screen.findByRole("button", { name: "Restore skill" }));

  expect(await screen.findByRole("button", { name: "Edit" })).toBeInTheDocument();
});

// fails if: a Skill that does not exist, or that the person cannot see, shows anything but Page not found
it("a skill the API does not find reads Page not found", async () => {
  renderPage({
    [`/api/library/skills/${ID}`]: {
      status: 404,
      body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" },
    },
  });

  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
});

// fails if: a Skill whose Collection was removed from the Library cannot drop it, the page does not say it is
// unavailable, or the save still sends it (review of #645, finding 1)
it("a skill with a removed Collection shows it as unavailable, and the editor takes it away", async () => {
  const api = renderPage({
    "/api/collections": [
      { status: 200, body: { collections: [], canCreate: true } },
      { status: 200, body: { collections: [], canCreate: true } },
    ],
    "/api/library/tools": { status: 200, body: { tools: [] } },
    [`PUT /api/library/skills/${ID}`]: { status: 200, body: { ...RESEARCH, collections: [] } },
  });

  expect(await screen.findByText("Unavailable · removed from the Library")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const removed = await screen.findByRole("checkbox", { name: /Interviews/ });
  expect(removed).toBeChecked();
  fireEvent.click(removed);
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  expect(
    within(await screen.findByRole("list", { name: "What changed" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["CollectionsRemoved: Interviews"]);
  fireEvent.click(screen.getByRole("button", { name: "Update skill" }));

  await waitFor(() => expect(api.bodies).toEqual([{ ...pick(RESEARCH), collectionIds: [] }]));
});

function pick(skill: SkillResponse) {
  return {
    name: skill.name,
    description: skill.description,
    whenToUse: skill.whenToUse,
    instructions: skill.instructions,
    collectionIds: skill.collections.map((each) => each.id),
    toolIds: skill.tools.map((each) => each.id),
  };
}
