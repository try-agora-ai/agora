import type { SkillResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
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
  tools: [],
  usedBy: [{ id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1", name: "Atlas", archived: false }],
  origin: "workspace",
};

function renderPage(routes: Parameters<typeof fakeApiFetch>[0], opened = false) {
  const api = fakeApiFetch({
    [`/api/library/skills/${ID}`]: { status: 200, body: RESEARCH },
    ...routes,
  });
  render(<Page client={createApiClient({ fetch: api.fetch })} opened={opened} />);
  return api;
}

/** The page, with its editor open as its address would open it (#777). */
function Page({ client, opened }: { client: ReturnType<typeof createApiClient>; opened: boolean }) {
  const [editing, setEditing] = useState(opened);
  return (
    <SkillPage
      client={client}
      skillId={ID}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onBack={() => undefined}
      editing={editing}
      onEdit={() => setEditing(true)}
      onCloseEditor={() => setEditing(false)}
    />
  );
}

const openTab = (name: RegExp) => {
  fireEvent.mouseDown(screen.getByRole("tab", { name }));
  fireEvent.click(screen.getByRole("tab", { name }));
};

// fails if: Edit opens on Metis, which is for starting a Skill With Metis, instead of on the Skill as it is (#764)
it("Edit opens the editor on Summary", async () => {
  renderPage({ "/api/library/tools": { status: 200, body: { tools: [] } } });

  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));

  expect(await screen.findByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true");
});

// fails if: the page leaves out when to use or the instructions, or Used by does not name the agents
it("shows the skill's info and the agents that use it", async () => {
  renderPage({});

  expect(await screen.findByRole("heading", { name: "Customer research" })).toBeInTheDocument();
  expect(screen.getByText("Quote the customer, then name the pattern.")).toBeInTheDocument();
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

  // #777: saved, the editor closes back to the page, which shows the new version.
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Answer with a table.")).toBeInTheDocument();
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
  const restore = await screen.findByRole("button", { name: "Restore skill" });
  expect(screen.getByText("Archived", { selector: "span" })).toBeVisible();
  fireEvent.click(restore);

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

// fails if: the page or the editor shows Collections for a Skill, reads the Library's, or the save sends any
// (ADR-0082: a Skill has no Collections; the knowledge is the agent's)
it("the page and the editor show no Collections, and the save sends none", async () => {
  const api = renderPage({
    "/api/library/tools": { status: 200, body: { tools: [] } },
    [`PUT /api/library/skills/${ID}`]: { status: 200, body: { ...RESEARCH, version: 3, instructions: "Use a table." } },
  });

  expect(await screen.findByRole("heading", { name: "When to use" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Collections" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(await screen.findByRole("group", { name: /^Tools/ })).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: /^Collections/ })).toBeNull();
  expect(screen.queryByText(/Collection/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Use a table." } });
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Update skill" }));

  await waitFor(() => expect(api.bodies).toEqual([{ ...pick(RESEARCH), instructions: "Use a table." }]));
  expect(api.requests.some((request) => request.includes("/api/collections"))).toBe(false);
});

function pick(skill: SkillResponse) {
  return {
    name: skill.name,
    description: skill.description,
    whenToUse: skill.whenToUse,
    instructions: skill.instructions,
    toolIds: skill.tools.map((each) => each.id),
  };
}

// #766, ADR-0083: a Skill of origin Agora, which an Owner reads and never edits nor archives.

// fails if: "Agora help" offers Edit or Archive, does not say it is Agora's, or its editor opens at its address
it("Agora help reads as Agora's, without Edit nor Archive, and its address of editing opens no editor", async () => {
  renderPage(
    {
      [`/api/library/skills/${ID}`]: {
        status: 200,
        body: { ...RESEARCH, name: "Agora help", usedBy: [], origin: "agora" },
      },
    },
    true,
  );

  expect(await screen.findByRole("heading", { name: "Agora help" })).toBeVisible();
  expect(screen.getByText("By Agora · read only")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

// fails if: a Skill of the workspace stops saying it is the workspace's, or loses Edit and Archive
it("a Skill of the workspace says so, with Edit and Archive", async () => {
  renderPage({});

  expect(await screen.findByText("Workspace skill · v2")).toBeVisible();
  expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Archive" })).toBeVisible();
});
