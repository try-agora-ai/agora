import { expect, type Locator, type Page } from "@playwright/test";

// #758 (ADR-0082): a Room has the Collections its agents know, so the journeys change a Room's knowledge in the
// agent's editor, as a person does: Add knowledge, the X of a Collection's card, and Review changes.

/** Marks `collections` in Add knowledge of the editor `form`, and adds them. */
export async function addKnowledge(page: Page, form: Locator, collections: string[]) {
  await form.getByRole("button", { name: "Add knowledge", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Add knowledge", exact: true });
  for (const name of collections) await picker.getByRole("button", { name, exact: true }).click();
  await picker.getByRole("button", { name: "Add knowledge", exact: true }).click();
  await expect(picker).toHaveCount(0);
  for (const name of collections) await expect(form.getByRole("listitem", { name, exact: true })).toBeVisible();
}

/**
 * Creates the agent `name` that knows exactly `collections`, in Library → Agents → the editor of a new agent. #1409
 * (ADR-0170): a new agent starts with the Company, ticked once the Collections are read; it is taken out unless asked.
 */
export async function createAgentKnowing(page: Page, name: string, description: string, collections: string[]) {
  await page.goto("/library/agents/new");
  const form = page.getByRole("form", { name: "Create new agent", exact: true });
  await form.getByLabel("Name").fill(name);
  await form.getByLabel("Description").fill(description);
  await form.getByLabel("Instructions").fill("Answer in one sentence, from what you know.");
  // The model the other journeys give their agents; the stack's fake provider answers for it.
  await form.getByRole("combobox", { name: "Model", exact: true }).selectOption({ label: "GPT-6 Luna" });
  await addKnowledge(page, form, collections);
  if (!collections.includes("Company")) {
    // Add knowledge needed the Collections read, so the Company was ticked before it.
    await form.getByRole("button", { name: "Remove Company", exact: true }).click();
    await expect(form.getByRole("listitem", { name: "Company", exact: true })).toHaveCount(0);
  }
  await form.getByRole("button", { name: "Review configuration", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Review agent", exact: true })
    .getByRole("button", { name: "Create agent", exact: true })
    .click();
  // Once created, the agent opens in its own editor; the journeys go on from the catalog.
  await expect(page).toHaveURL(/\/library\/agents\/agent_[^/]+\/edit$/);
  await page.goto("/library/agents");
}

/**
 * The agent `name` learns `add` and forgets `remove`, saved in its editor with Review changes. The Rooms it is in follow
 * at once: what it learns comes in where every member reads it, and what it forgets leaves.
 */
export async function changeAgentKnowledge(
  page: Page,
  name: string,
  { add = [], remove = [] }: { add?: string[]; remove?: string[] },
) {
  await page.goto("/library/agents");
  await page
    .getByRole("listitem", { name, exact: true })
    .getByRole("button", { name: `Actions for ${name}` })
    .click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const form = page.getByRole("form", { name: `Edit ${name}`, exact: true });
  if (add.length > 0) await addKnowledge(page, form, add);
  for (const collection of remove) {
    await form.getByRole("button", { name: `Remove ${collection}`, exact: true }).click();
    await expect(form.getByRole("listitem", { name: collection, exact: true })).toHaveCount(0);
  }
  await form.getByRole("button", { name: "Review changes", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Review changes", exact: true })
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect(page).toHaveURL(/\/library\/agents$/);
}

/**
 * #1446: the agent `name` back to knowing nothing, as the demo data writes it: every capability of its editor taken
 * out and saved. The journeys share one stack in the order of their files, and another journey may leave the agent
 * knowing a Collection a person does not read, which hides the agent from that person (#945).
 */
export async function forgetAllKnowledge(page: Page, name: string) {
  await page.goto("/library/agents");
  await page
    .getByRole("listitem", { name, exact: true })
    .getByRole("button", { name: `Actions for ${name}` })
    .click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const form = page.getByRole("form", { name: `Edit ${name}`, exact: true });
  const list = form.getByRole("list", { name: "Capabilities of this agent", exact: true });
  const known = list.getByRole("listitem");
  // Once read, the block shows either what the agent knows or, when nothing, the providers' logos.
  await expect(list.or(form.getByTestId("capabilities-logos"))).toBeVisible();
  if ((await known.count()) === 0) return;
  // The names first: each removal shifts the cards, so a card's locator by position would point at the next one.
  const names = await known.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? ""));
  for (const label of names) await form.getByRole("button", { name: `Remove ${label}`, exact: true }).click();
  await expect(known).toHaveCount(0);
  await form.getByRole("button", { name: "Review changes", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Review changes", exact: true })
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect(page).toHaveURL(/\/library\/agents$/);
}
