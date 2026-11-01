import type { AgentResponse } from "@agora/contracts";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { type ComponentProps, useState } from "react";
import { expect, it } from "vitest";
import { SKILLS_PATH, TOOLS_PATH } from "@/lib/route.ts";
import { type Capabilities, CapabilitiesBlock } from "./capabilities-block.tsx";

// #740: the agent's Skills and Tools in one block, "Capabilities and knowledge", as Dust's
// (journeys/dust/09-capabilities-knowledge.png).

const RESEARCH = {
  id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Customer research",
  description: "When a customer is named",
};
const NOTES = { id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2", name: "Meeting notes", description: "Summaries" };
const OLD = { id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3", name: "Old notes", archived: true };
const LINEAR = {
  id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c1",
  name: "Linear",
  serverUrl: "https://mcp.linear.app/mcp",
  audience: { name: "Product docs" },
};
const SUPPORT = {
  id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c2",
  name: "Support desk",
  serverUrl: "https://mcp.support.acme.com/mcp",
  audience: null,
};
const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace" };
const ATLAS: AgentResponse = {
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Atlas",
  description: "",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 3,
  archived: false,
  createdBy: ADA,
  editedBy: ADA,
  canManage: true,
  tools: [],
  skills: [],
  collections: [],
  hiddenCollectionCount: 0,
};

type Props = ComponentProps<typeof CapabilitiesBlock>;

function Block({ initial = { toolIds: [], skillIds: [] }, ...props }: Partial<Props> & { initial?: Capabilities }) {
  const [selected, setSelected] = useState(initial);
  return (
    <>
      <CapabilitiesBlock
        tools={[LINEAR, SUPPORT]}
        skills={[RESEARCH, NOTES]}
        agent={null}
        selected={selected}
        onChange={setSelected}
        disabled={false}
        errors={[]}
        workspaceName="Acme"
        canOpenLibrary
        go={() => undefined}
        {...props}
      />
      <output aria-label="Tools picked">{selected.toolIds.join(",")}</output>
      <output aria-label="Skills picked">{selected.skillIds.join(",")}</output>
    </>
  );
}

const block = () => screen.getByRole("region", { name: "Capabilities and knowledge" });
const list = () => within(block()).getByRole("list", { name: "Capabilities of this agent" });
const cards = () =>
  within(list())
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));
const card = (name: string) => within(block()).getByRole("listitem", { name });
const markOf = (item: HTMLElement) => item.querySelector("[data-provider]")?.getAttribute("data-provider");

// fails if: the empty block lacks the strip or either button, shows cards with nothing chosen, or still a placeholder
it("empty, shows the strip of logos with Add capabilities and Add knowledge", () => {
  render(<Block />);

  expect(within(block()).getByTestId("capabilities-logos")).toBeVisible();
  expect(
    within(block())
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Add capabilities", "Add knowledge"]);
  expect(within(block()).queryByRole("list")).toBeNull();
  expect(within(block()).queryByRole("status")).toBeNull();
  expect(block().querySelector('[data-slot="skeleton"]')).toBeNull();
});

// fails if: a logo of the strip is missing or read aloud, or the strip takes the focus (it is decoration)
it("keeps the logos out of the focus order and of what a screen reader names", () => {
  render(<Block />);

  const strip = within(block()).getByTestId("capabilities-logos");
  const images = [...strip.querySelectorAll("img")];
  expect(images.map((image) => image.getAttribute("src"))).toEqual([
    "/assets/providers/notion.svg",
    "/assets/providers/github.svg",
    "/assets/providers/linear.svg",
    "/assets/providers/atlassian.svg",
    "/assets/providers/intercom.svg",
    "/assets/providers/gitlab.svg",
    "/assets/providers/asana.svg",
    "/assets/providers/canva.svg",
    "/assets/providers/supabase.svg",
  ]);
  for (const image of images) expect(image).toHaveAttribute("alt", "");
  expect(markOf(strip)).toBe("files");
  expect(strip).toHaveAttribute("aria-hidden", "true");
  expect(strip.querySelectorAll("a, button, input, [tabindex]")).toHaveLength(0);
});

// fails if: Add knowledge saves something, or says nothing when pressed
it("Add knowledge says it is coming soon and changes nothing", () => {
  render(<Block />);

  fireEvent.click(within(block()).getByRole("button", { name: "Add knowledge" }));

  expect(within(block()).getByRole("status")).toHaveTextContent("Knowledge for agents is coming soon.");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByLabelText("Tools picked")).toHaveTextContent("");
  expect(screen.getByLabelText("Skills picked")).toHaveTextContent("");
  expect(within(block()).queryByText(/Room/)).toBeNull();
});

// fails if: the chosen Skills and Tools do not show as cards, with what each says, or the buttons stay in the body
it("with capabilities chosen, shows a card for each and the buttons in the header", () => {
  render(<Block initial={{ toolIds: [LINEAR.id, SUPPORT.id], skillIds: [RESEARCH.id] }} />);

  expect(cards()).toEqual(["Customer research", "Linear", "Support desk"]);
  expect(block().querySelector('[data-slot="skeleton"]')).toBeNull();
  expect(card("Customer research")).toHaveTextContent(/^Customer researchWhen a customer is named$/);
  expect(card("Linear")).toHaveTextContent(/LinearAudience: Product docs$/);
  expect(markOf(card("Linear"))).toBe("linear");
  expect(card("Support desk")).toHaveTextContent(/^Support deskAudience: Workspace$/);
  expect(markOf(card("Support desk"))).toBe("mcp_server");
  expect(within(block()).queryByTestId("capabilities-logos")).toBeNull();
  const header = within(block()).getByRole("heading", { name: "Capabilities and knowledge" }).closest("header");
  if (header === null) throw new Error("The block has no header");
  expect(
    within(header)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Add capabilities", "Add knowledge"]);
});

// fails if: removing a card leaves the capability on the agent's draft, or takes another with it
it("removing a card takes the capability off the draft", () => {
  render(<Block initial={{ toolIds: [LINEAR.id, SUPPORT.id], skillIds: [RESEARCH.id, NOTES.id] }} />);

  fireEvent.click(within(block()).getByRole("button", { name: "Remove Linear" }));
  fireEvent.click(within(block()).getByRole("button", { name: "Remove Customer research" }));

  expect(cards()).toEqual(["Meeting notes", "Support desk"]);
  expect(screen.getByLabelText("Tools picked")).toHaveTextContent(new RegExp(`^${SUPPORT.id}$`));
  expect(screen.getByLabelText("Skills picked")).toHaveTextContent(new RegExp(`^${NOTES.id}$`));
});

// fails if: an archived Skill the agent has is hidden, unnamed or not removable
it("an archived Skill the agent has shows as a card, to be removed", () => {
  render(<Block agent={{ ...ATLAS, skills: [OLD] }} initial={{ toolIds: [], skillIds: [OLD.id] }} />);

  expect(card("Old notes")).toHaveTextContent(/^Old notesArchived · keeps working for this agent$/);
  fireEvent.click(within(block()).getByRole("button", { name: "Remove Old notes" }));
  expect(screen.getByLabelText("Skills picked")).toHaveTextContent("");
});

// fails if: what the workspace's lists could not be read loses its name on the agent's cards, or the failure is silent
it("when the lists are not read, the agent's capabilities keep their names and the block says why", () => {
  const unknown = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c9";
  render(
    <Block
      tools="failed"
      skills="failed"
      agent={{ ...ATLAS, tools: [{ id: LINEAR.id, name: "Linear" }], skills: [{ ...RESEARCH, archived: false }] }}
      initial={{ toolIds: [LINEAR.id, unknown], skillIds: [RESEARCH.id] }}
    />,
  );

  expect(cards()).toEqual(["Customer research", "Linear", unknown]);
  expect(card("Customer research")).toHaveTextContent(/^Customer research$/);
  expect(card("Linear")).toHaveTextContent(/^Linear$/);
  expect(markOf(card("Linear"))).toBe("mcp_server");
  expect(
    within(block())
      .getAllByRole("alert")
      .map((alert) => alert.textContent),
  ).toEqual([
    "Couldn't read the Tools of the workspace. Open the editor again; the agent keeps the ones it has.",
    "Couldn't read the skills of the workspace. Open the editor again; the agent keeps the ones it has.",
  ]);
});

// fails if: a Skill the agent no longer has a name for shows a blank card
it("a Skill named nowhere shows by its id", () => {
  render(<Block skills="failed" agent={ATLAS} initial={{ toolIds: [], skillIds: [NOTES.id] }} />);

  expect(cards()).toEqual([NOTES.id]);
  expect(within(block()).getAllByRole("alert")).toHaveLength(1);
});

// fails if: the block offers its buttons or cards before both lists are read
it.each([
  ["Tools", { tools: undefined }],
  ["Skills", { skills: undefined }],
])("while the %s are read, shows only a placeholder", (_, lists) => {
  render(<Block {...lists} initial={{ toolIds: [LINEAR.id], skillIds: [] }} />);

  expect(block().querySelector('[data-slot="skeleton"]')).not.toBeNull();
  expect(within(block()).queryByRole("button")).toBeNull();
  expect(within(block()).queryByRole("list")).toBeNull();
  expect(within(block()).queryByRole("alert")).toBeNull();
});

// fails if: the block can be changed while the agent is being saved
it("while saving, its buttons are disabled", () => {
  const { unmount } = render(<Block disabled />);
  for (const button of within(block()).getAllByRole("button")) expect(button).toBeDisabled();
  unmount();

  render(<Block disabled initial={{ toolIds: [LINEAR.id], skillIds: [] }} />);
  for (const button of within(block()).getAllByRole("button")) expect(button).toBeDisabled();
});

// fails if: why the API refused the Tools or the Skills does not show in the block
it("shows each refusal it is given", () => {
  render(<Block errors={["Choose at most 20 Tools.", "Choose active skills."]} />);

  expect(
    within(block())
      .getAllByRole("alert")
      .map((alert) => alert.textContent),
  ).toEqual(["Choose at most 20 Tools.", "Choose active skills."]);
});

const openCatalog = () => {
  fireEvent.click(within(block()).getByRole("button", { name: "Add capabilities" }));
  return screen.getByRole("dialog", { name: "Add capabilities" });
};
const offered = (dialog: HTMLElement) =>
  within(within(dialog).getByRole("list", { name: "Catalog" }))
    .queryAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));
const pressed = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("button", { pressed: true })
    .map((button) => button.getAttribute("aria-label") ?? button.textContent);

// fails if: the catalog does not filter by All, Skills and Tools, or offers what the agent already has
it("Add capabilities filters by All, Skills and Tools, leaving out what the agent has", () => {
  render(<Block initial={{ toolIds: [SUPPORT.id], skillIds: [NOTES.id] }} />);
  const dialog = openCatalog();

  expect(pressed(dialog)).toEqual(["All"]);
  expect(offered(dialog)).toEqual(["Customer research", "Linear"]);
  expect(within(dialog).getByRole("button", { name: "Customer research" })).toHaveTextContent(
    /^Customer researchWhen a customer is named$/,
  );
  expect(within(dialog).getByRole("button", { name: "Linear" })).toHaveTextContent(/LinearAudience: Product docs$/);
  fireEvent.click(within(dialog).getByRole("button", { name: "Skills" }));
  expect(pressed(dialog)).toEqual(["Skills"]);
  expect(offered(dialog)).toEqual(["Customer research"]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Tools" }));
  expect(pressed(dialog)).toEqual(["Tools"]);
  expect(offered(dialog)).toEqual(["Linear"]);
  fireEvent.click(within(dialog).getByRole("button", { name: "All" }));
  expect(offered(dialog)).toEqual(["Customer research", "Linear"]);
});

// fails if: the search does not narrow the catalog by name, whatever its case and spaces, or is silent on no match
it("Add capabilities searches by name", () => {
  render(<Block />);
  const dialog = openCatalog();
  const search = within(dialog).getByRole("searchbox", { name: "Search capabilities" });

  fireEvent.change(search, { target: { value: " NOTES " } });
  expect(offered(dialog)).toEqual(["Meeting notes"]);
  expect(within(dialog).queryByRole("status")).toBeNull();
  fireEvent.change(search, { target: { value: " zebra " } });
  expect(offered(dialog)).toEqual([]);
  expect(within(dialog).getByRole("status")).toHaveTextContent(/^No capability matches "zebra"\.$/);
});

// fails if: a catalog left with nothing to add says nothing, or speaks of a search nobody typed
it("Add capabilities says when the agent already has everything", () => {
  render(<Block initial={{ toolIds: [LINEAR.id, SUPPORT.id], skillIds: [RESEARCH.id, NOTES.id] }} />);
  const dialog = openCatalog();

  expect(offered(dialog)).toEqual([]);
  expect(within(dialog).getByRole("status")).toHaveTextContent(/^This agent already has everything here\.$/);
  expect(within(dialog).queryByRole("link")).toBeNull();
});

// fails if: several capabilities cannot be added at once, the footer does not count them, a card cannot be unmarked,
// or closing adds anything
it("Add capabilities adds several at once from its footer", () => {
  render(<Block />);
  let dialog = openCatalog();

  expect(within(dialog).getByRole("button", { name: "Add capabilities (0)" })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Meeting notes" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Linear" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Support desk" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Support desk" }));
  expect(pressed(dialog)).toEqual(["All", "Meeting notes", "Linear"]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByLabelText("Tools picked")).toHaveTextContent("");

  dialog = openCatalog();
  expect(pressed(dialog)).toEqual(["All"]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Meeting notes" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Linear" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add capabilities (2)" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(cards()).toEqual(["Meeting notes", "Linear"]);
  expect(screen.getByLabelText("Tools picked")).toHaveTextContent(new RegExp(`^${LINEAR.id}$`));
  expect(screen.getByLabelText("Skills picked")).toHaveTextContent(new RegExp(`^${NOTES.id}$`));
});

// fails if: a workspace with Skills but no Tools, or the reverse, is taken for one with neither
it.each([
  ["Skills", { tools: [] }, ["Customer research", "Meeting notes"]],
  ["Tools", { skills: [] }, ["Linear", "Support desk"]],
])("with only %s in the workspace, the catalog offers them", (_, lists, names) => {
  render(<Block {...lists} />);

  expect(offered(openCatalog())).toEqual(names);
});

// fails if: a workspace without Tools nor Skills leaves the Owner no way to the Library, or the browser follows the link
// out of the editor (#647)
it("with nothing in the workspace, the catalog links an Owner to the Library, in the editor", () => {
  const opened: string[] = [];
  render(<Block tools={[]} skills={[]} go={(path) => opened.push(path)} />);
  const dialog = openCatalog();

  expect(within(dialog).queryByRole("list", { name: "Catalog" })).toBeNull();
  expect(within(dialog).getByText(/^No skills or tools in Acme yet\./)).toHaveTextContent(
    "No skills or tools in Acme yet. Create them in Library → Skills and Library → Tools, then add them here.",
  );
  // The editor opens them itself: the browser does not follow the link.
  expect(fireEvent.click(within(dialog).getByRole("link", { name: "Library → Skills" }))).toBe(false);
  expect(fireEvent.click(within(dialog).getByRole("link", { name: "Library → Tools" }))).toBe(false);
  expect(opened).toEqual([SKILLS_PATH, TOOLS_PATH]);
});

// fails if: a member is linked to Library pages they get Page not found on (#647)
it("with nothing in the workspace, the catalog tells a member who adds them, without links", () => {
  render(<Block tools={[]} skills={[]} canOpenLibrary={false} />);
  const dialog = openCatalog();

  expect(within(dialog).queryAllByRole("link")).toEqual([]);
  expect(within(dialog).getByText("No skills or tools in Acme yet. An Owner adds them in the Library.")).toBeVisible();
});
