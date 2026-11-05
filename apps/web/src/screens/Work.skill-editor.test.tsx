import type { SkillResponse } from "@agora/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import { NO_ROOMS, renderApp, SIGNED_IN, sidebar } from "../testing/render-app.tsx";

// #777: the editor of a Skill opens over the list (Create skill) or over the Skill's page (Edit), at its own address,
// as the agent's (#741).

const RESEARCH: SkillResponse = {
  id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Customer research",
  description: "Turns interviews into findings",
  whenToUse: "Use when asked.",
  instructions: "Be brief.",
  version: 2,
  archived: false,
  editedAt: "2026-10-31T09:00:00.000Z",
  tools: [],
  usedBy: [],
  origin: "workspace",
};
const SKILL_PATH = `/library/skills/${RESEARCH.id}`;

const ROUTES = {
  "/api/me": SIGNED_IN,
  "/api/rooms": NO_ROOMS,
  "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
  "/api/library/skills": { status: 200, body: { skills: [RESEARCH] } },
  [`/api/library/skills/${RESEARCH.id}`]: { status: 200, body: RESEARCH },
  "/api/library/tools": { status: 200, body: { tools: [] } },
};

/** From the home of Work to Library → Skills: a move to another page, which takes the focus to its title (#475). */
async function openSkills() {
  await screen.findByRole("navigation", { name: "Sidebar" });
  await openSidebarArea("Library");
  fireEvent.click(await within(sidebar()).findByRole("link", { name: "Skills" }));
  await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Skills" })).toHaveFocus());
}

// fails if: Create skill opens anywhere but over the list at its own address, closing it leaves the focus off the button
// that opened it, or reloading does not reopen it
it("Create skill opens over the list at its own address, gives the focus back, and reopens on reload", async () => {
  window.history.replaceState(null, "", "/");
  renderApp(ROUTES);
  await openSkills();
  const opener = await screen.findByRole("button", { name: "Create skill" });
  opener.focus();
  fireEvent.pointerDown(opener, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "With Metis" }));

  expect(await screen.findByRole("dialog", { name: "Create new skill" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/skills/new");
  // #764: With Metis opens on Metis.
  expect(screen.getByRole("tab", { name: "Metis" })).toHaveAttribute("aria-selected", "true");
  // The list stays under it, out of reach.
  expect(opener.closest('[aria-hidden="true"]')).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  await waitFor(() => expect(window.location.pathname).toBe("/library/skills"));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(opener).toHaveFocus());

  cleanup();
  renderApp(ROUTES, "/library/skills/new");
  expect(await screen.findByRole("dialog", { name: "Create new skill" })).toBeVisible();
});

// fails if: Create skill ▾ From scratch opens anywhere but at its own address, or on Metis (#764)
it("Create skill ▾ From scratch opens the editor at its own address, on Summary", async () => {
  window.history.replaceState(null, "", "/");
  renderApp(ROUTES);
  await openSkills();
  fireEvent.pointerDown(await screen.findByRole("button", { name: "Create skill" }), { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "From scratch" }));

  expect(await screen.findByRole("dialog", { name: "Create new skill" })).toBeVisible();
  expect(window.location.pathname).toBe("/library/skills/new/scratch");
  expect(screen.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true");
});

// fails if: Edit opens anywhere but over the Skill's page at its own address, closing it leaves the focus off Edit, or
// reloading does not reopen it
it("Edit opens over the Skill's page at its own address, gives the focus back, and reopens on reload", async () => {
  window.history.replaceState(null, "", "/");
  renderApp(ROUTES);
  await openSkills();
  fireEvent.click(await screen.findByRole("button", { name: /Customer research/ }));
  const edit = await screen.findByRole("button", { name: "Edit" });
  edit.focus();
  fireEvent.click(edit);

  expect(await screen.findByRole("dialog", { name: "Edit Customer research" })).toBeVisible();
  expect(window.location.pathname).toBe(`${SKILL_PATH}/edit`);
  fireEvent.keyDown(screen.getByRole("dialog", { name: "Edit Customer research" }), { key: "Escape" });

  await waitFor(() => expect(window.location.pathname).toBe(SKILL_PATH));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(edit).toHaveFocus());

  // The page under the editor still leads back to the list.
  fireEvent.click(screen.getByRole("button", { name: "All skills" }));
  await waitFor(() => expect(window.location.pathname).toBe("/library/skills"));

  cleanup();
  renderApp(ROUTES, `${SKILL_PATH}/edit`);
  expect(await screen.findByRole("dialog", { name: "Edit Customer research" })).toBeVisible();
});
