import { expect } from "@playwright/test";
import { addKnowledge } from "./agent-knowledge.ts";
import { api, bodyOf, type Person } from "./collaboration.ts";
import { stackInfo } from "./stack.ts";

/**
 * #393: the Owner connects the stack's fake Linear for the Collection Delivery, with create_issue needing approval, and
 * Atlas has its Tool (ADR-0168: every active agent gets a new Tool; the Owner sets Atlas to Ask for approval). #442: shared with the archive journey, which needs a pending approval too. #755, #758
 * (ADR-0082): a Tool for a Collection applies only to an agent that knows it, and a Room no longer links one, so Atlas
 * learns Delivery in the same edit.
 */
export async function connectLinear(owner: Person) {
  const page = owner.page;
  await page.goto("/library/tools");
  await page.getByRole("button", { name: "Add tool", exact: true }).first().click();
  // #623, #708: "Add tool" opens on the catalog, "Add tools"; the fake Linear of the stack is a custom server, added
  // with Add MCP server in a dialog over it.
  await page
    .getByRole("dialog", { name: "Add tools", exact: true })
    .getByRole("button", { name: "Add MCP server" })
    .click();
  const add = page.getByRole("dialog", { name: "Add MCP server", exact: true });
  // #622: the shared account signs in by default; this journey gives the fake server's token.
  await add.getByRole("button", { name: "Use a token instead", exact: true }).click();
  await add.getByRole("textbox", { name: "Name", exact: true }).fill("Linear");
  await add.getByRole("textbox", { name: "Address", exact: true }).fill(stackInfo().toolServer.url);
  await add.getByRole("textbox", { name: "Token", exact: true }).fill(stackInfo().toolServer.token);
  await add.getByRole("textbox", { name: "Account", exact: true }).fill("agora-bot@northwind.test");
  await add.getByRole("button", { name: "Set up connection", exact: true }).click();
  const setup = page.getByRole("dialog", { name: "Set up Linear", exact: true });
  // ADR-0168: the set up lists the agents' access too; the operations are their own list.
  await expect(setup.getByRole("list", { name: "Operations", exact: true }).getByRole("listitem")).toHaveCount(3);
  await setup.getByRole("button", { name: "Audience: Workspace", exact: true }).click();
  await expect(page.getByRole("menuitemradio", { name: "Delivery", exact: true })).toBeVisible();
  await page.getByRole("menuitemradio", { name: "Delivery", exact: true }).click();
  for (const operation of ["list_issues", "get_issue"]) {
    await setup.getByRole("listitem", { name: operation, exact: true }).getByText("Read", { exact: true }).click();
  }
  // ADR-0168: Agora suggested create_issue a Write, and Atlas got the Tool at Read and write; the journeys need its
  // write to wait for approval, so the Owner narrows Atlas to Ask for approval here.
  await expect(
    setup.getByRole("listitem", { name: "create_issue", exact: true }).getByRole("radio", { name: "Write" }),
  ).toBeChecked();
  const atlasAccess = setup.getByRole("radiogroup", { name: "Access of Atlas", exact: true });
  await atlasAccess.getByText("Ask for approval", { exact: true }).click();
  await expect(atlasAccess.getByRole("radio", { name: "Ask for approval" })).toBeChecked();
  await setup.getByRole("button", { name: "Add tool", exact: true }).click();
  await expect(setup).toHaveCount(0);
  await page.goto("/library/agents");
  await page
    .getByRole("listitem", { name: "Atlas", exact: true })
    .getByRole("button", { name: "Actions for Atlas" })
    .click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  // #431, #812: the editor is a modal, and the button of an agent that exists is Review changes, whose dialog saves.
  const edit = page.getByRole("form", { name: "Edit Atlas", exact: true });
  // ADR-0168: a Tool connected is every active agent's already, so Atlas has Linear before this edit.
  await expect(edit.getByRole("listitem", { name: "Linear", exact: true })).toBeVisible();
  if ((await edit.getByRole("listitem", { name: "Delivery", exact: true }).count()) === 0) {
    await addKnowledge(page, edit, ["Delivery"]);
  }
  await edit.getByRole("button", { name: "Review changes", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Review changes", exact: true });
  await review.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/library\/agents$/);
  const stored = await bodyOf<{
    tools: Array<{
      id: string;
      name: string;
      audience: { name: string } | null;
      operations: Array<{ name: string; access: string }>;
    }>;
  }>(await api(owner, "GET", "/library/tools"), 200);
  expect(
    stored.tools.map(({ name, audience, operations }) => ({
      name,
      audience: audience?.name,
      operations: operations.map(({ name, access }) => ({ name, access })).sort((a, b) => a.name.localeCompare(b.name)),
    })),
  ).toEqual([
    {
      name: "Linear",
      audience: "Delivery",
      operations: [
        { name: "create_issue", access: "write" },
        { name: "get_issue", access: "read" },
        { name: "list_issues", access: "read" },
      ],
    },
  ]);
  const agents = await bodyOf<{ agents: Array<{ name: string; tools: Array<{ name: string }> }> }>(
    await api(owner, "GET", "/agents"),
    200,
  );
  expect(agents.agents.find((agent) => agent.name === "Atlas")?.tools.map((tool) => tool.name)).toEqual(["Linear"]);
  // ADR-0168: Add tool saved Atlas at Ask for approval, so its write waits for the Room.
  const linearId = stored.tools.find((tool) => tool.name === "Linear")?.id;
  const access = await bodyOf<{ items: Array<{ agent: { name: string }; level: string | null }> }>(
    await api(owner, "GET", `/library/tools/${linearId}/access`),
    200,
  );
  expect(access.items.find((item) => item.agent.name === "Atlas")?.level).toBe("ask");
}

/** #442: whether the stack already has the Linear Tool, given by the actions journey earlier in the same run. */
export async function linearConnected(owner: Person) {
  const { tools } = await bodyOf<{ tools: Array<{ name: string }> }>(await api(owner, "GET", "/library/tools"), 200);
  return tools.some((tool) => tool.name === "Linear");
}
