import type { AgentResponse } from "@agora/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { type ComponentProps, useState } from "react";
import { expect, it } from "vitest";
import { COLLECTIONS_PATH, SKILLS_PATH, TOOLS_PATH } from "@/lib/route.ts";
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
  reasoningLevel: "low",
  version: 3,
  archived: false,
  createdBy: ADA,
  editedBy: ADA,
  editReason: null,
  canManage: true,
  tools: [],
  skills: [],
  collections: [],
  hiddenCollectionCount: 0,
};

type Props = ComponentProps<typeof CapabilitiesBlock>;

function Block({
  initial = { toolIds: [], skillIds: [], collectionIds: [] },
  ...props
}: Partial<Props> & { initial?: Capabilities }) {
  const [selected, setSelected] = useState(initial);
  return (
    <>
      <CapabilitiesBlock
        tools={[LINEAR, SUPPORT]}
        skills={[RESEARCH, NOTES]}
        collections={[]}
        dataSources={null}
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
    "/assets/providers/supabase.svg",
  ]);
  for (const image of images) expect(image).toHaveAttribute("alt", "");
  expect(markOf(strip)).toBe("files");
  expect(strip).toHaveAttribute("aria-hidden", "true");
  expect(strip.querySelectorAll("a, button, input, [tabindex]")).toHaveLength(0);
});

// fails if: the chosen Skills and Tools do not show as cards, with what each says, or the buttons stay in the body
it("with capabilities chosen, shows a card for each and the buttons in the header", () => {
  render(<Block initial={{ toolIds: [LINEAR.id, SUPPORT.id], skillIds: [RESEARCH.id], collectionIds: [] }} />);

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
  render(
    <Block initial={{ toolIds: [LINEAR.id, SUPPORT.id], skillIds: [RESEARCH.id, NOTES.id], collectionIds: [] }} />,
  );

  fireEvent.click(within(block()).getByRole("button", { name: "Remove Linear" }));
  fireEvent.click(within(block()).getByRole("button", { name: "Remove Customer research" }));

  expect(cards()).toEqual(["Meeting notes", "Support desk"]);
  expect(screen.getByLabelText("Tools picked")).toHaveTextContent(new RegExp(`^${SUPPORT.id}$`));
  expect(screen.getByLabelText("Skills picked")).toHaveTextContent(new RegExp(`^${NOTES.id}$`));
});

// fails if: an archived Skill the agent has is hidden, unnamed or not removable
it("an archived Skill the agent has shows as a card, to be removed", () => {
  render(
    <Block agent={{ ...ATLAS, skills: [OLD] }} initial={{ toolIds: [], skillIds: [OLD.id], collectionIds: [] }} />,
  );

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
      initial={{ toolIds: [LINEAR.id, unknown], skillIds: [RESEARCH.id], collectionIds: [] }}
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
  render(<Block skills="failed" agent={ATLAS} initial={{ toolIds: [], skillIds: [NOTES.id], collectionIds: [] }} />);

  expect(cards()).toEqual([NOTES.id]);
  expect(within(block()).getAllByRole("alert")).toHaveLength(1);
});

// fails if: the block offers its buttons or cards before both lists are read
it.each([
  ["Tools", { tools: undefined }],
  ["Skills", { skills: undefined }],
])("while the %s are read, shows only a placeholder", (_, lists) => {
  render(<Block {...lists} initial={{ toolIds: [LINEAR.id], skillIds: [], collectionIds: [] }} />);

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

  render(<Block disabled initial={{ toolIds: [LINEAR.id], skillIds: [], collectionIds: [] }} />);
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
  render(<Block initial={{ toolIds: [SUPPORT.id], skillIds: [NOTES.id], collectionIds: [] }} />);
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
  render(
    <Block initial={{ toolIds: [LINEAR.id, SUPPORT.id], skillIds: [RESEARCH.id, NOTES.id], collectionIds: [] }} />,
  );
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

// #756 (ADR-0082): the agent's knowledge, the Collections the person reads.

const NOTION_SOURCE = {
  id: "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a5a1",
  name: "Notion",
  kind: "notion" as const,
};
const FILES_SOURCE = { id: "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a5a2", name: "Files", kind: "upload" as const };
const collectionOf = (id: string, name: string, dataSourceId: string, items = 1) => ({
  id: `collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a6${id}`,
  name,
  items: Array.from({ length: items }, (_, i) => ({
    dataSourceId,
    nodeId: `node_${i}`,
    title: `Page ${i}`,
    nodeKind: "page",
  })),
  createdAt: "2026-10-31T09:00:00.000Z",
  canManage: true,
  peopleWithAccess: null,
  roomCount: null,
});
const PLAYBOOK = collectionOf("a1", "Sales playbook", NOTION_SOURCE.id, 2);
const HANDBOOK = collectionOf("a2", "Handbook", FILES_SOURCE.id);
const DOCS = collectionOf("a3", "Product docs", NOTION_SOURCE.id);
const READ = [PLAYBOOK, HANDBOOK, DOCS];
const SOURCES = [NOTION_SOURCE, FILES_SOURCE];

const openKnowledge = () => {
  fireEvent.click(within(block()).getByRole("button", { name: "Add knowledge" }));
  return screen.getByRole("dialog", { name: "Add knowledge" });
};
const knowledgeOffered = (dialog: HTMLElement) =>
  within(within(dialog).getByRole("list", { name: "Collections" }))
    .queryAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));

// fails if: Add knowledge offers a Collection the person does not read, or one the agent knows, or hides where its
// content comes from from an Owner
it("Add knowledge offers only the Collections the person reads that the agent does not know, with their origin", () => {
  render(
    <Block
      collections={READ}
      dataSources={SOURCES}
      initial={{ toolIds: [], skillIds: [], collectionIds: [DOCS.id] }}
    />,
  );
  const dialog = openKnowledge();

  expect(knowledgeOffered(dialog)).toEqual(["Sales playbook", "Handbook"]);
  const playbook = within(dialog).getByRole("button", { name: "Sales playbook" });
  expect(playbook).toHaveTextContent(/Sales playbookFrom Notion · 2 pages$/);
  expect(markOf(playbook)).toBe("notion");
  expect(markOf(within(dialog).getByRole("button", { name: "Handbook" }))).toBe("files");
});

// fails if: someone who does not read the data sources sees an origin they cannot know, or no mark at all
it("for someone who does not read the data sources, a Collection shows its size and a folder", () => {
  render(<Block collections={READ} canOpenLibrary={false} />);
  const playbook = within(openKnowledge()).getByRole("button", { name: "Sales playbook" });

  expect(playbook).toHaveTextContent(/^Sales playbook2 pages$/);
  expect(markOf(playbook)).toBe("collection");
});

// fails if: a Collection with only files of its own folder shows no origin, or the generic folder, to anyone (#955)
it("a Collection with only files of its own folder shows Collection files and the mark of files", () => {
  const PEOPLE = {
    ...collectionOf("a4", "People", "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a5a9"),
    items: [
      {
        dataSourceId: "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a5a9",
        nodeId: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a5f1",
        title: "Notes.md",
        nodeKind: "file",
        inCollectionFolder: true,
      },
    ],
  };
  render(<Block collections={[PEOPLE]} canOpenLibrary={false} />);
  const people = within(openKnowledge()).getByRole("button", { name: "People" });

  expect(people).toHaveTextContent(/^PeopleFrom Collection files · 1 file$/);
  expect(markOf(people)).toBe("files");
});

// fails if: a folder's file hides the Connection a Collection also has, or a page of a source unknown hides the folder
it("a Collection with files of its folder and content of a Connection keeps the mark of the Connection", () => {
  const file = {
    dataSourceId: "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a5a9",
    nodeId: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a5f1",
    title: "Notes.md",
    nodeKind: "file",
    inCollectionFolder: true,
  };
  const MIXED = { ...PLAYBOOK, items: [...PLAYBOOK.items, file] };
  render(<Block collections={[MIXED]} dataSources={SOURCES} />);
  expect(markOf(within(openKnowledge()).getByRole("button", { name: "Sales playbook" }))).toBe("notion");
  cleanup();

  render(<Block collections={[MIXED]} canOpenLibrary={false} />);
  expect(markOf(within(openKnowledge()).getByRole("button", { name: "Sales playbook" }))).toBe("files");
});

// fails if: several Collections cannot be added at once, the Selection does not count them, closing adds anything, or
// an added Collection does not show as a card with its origin
it("Add knowledge adds several Collections at once, which show as cards", () => {
  render(<Block collections={READ} dataSources={SOURCES} />);
  let dialog = openKnowledge();

  expect(within(dialog).getByText("Selection (0)")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Add knowledge" })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Sales playbook" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Handbook" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Product docs" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Product docs" }));
  expect(within(dialog).getByText("Selection (2)")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Handbook" })).toHaveAttribute("aria-pressed", "true");
  expect(within(dialog).getByRole("button", { name: "Product docs" })).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(block()).queryByRole("list")).toBeNull();

  dialog = openKnowledge();
  expect(within(dialog).getByText("Selection (0)")).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Sales playbook" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Handbook" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add knowledge" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(cards()).toEqual(["Sales playbook", "Handbook"]);
  expect(card("Sales playbook")).toHaveTextContent(/^Sales playbookFrom Notion · 2 pages$/);
  expect(screen.getByLabelText("Tools picked")).toHaveTextContent("");
});

// fails if: a Collection card cannot be removed, or adding knowledge drops the Tools and Skills chosen
it("a Collection is removed from its card, and adding knowledge keeps the capabilities", () => {
  render(
    <Block
      collections={READ}
      initial={{ toolIds: [LINEAR.id], skillIds: [RESEARCH.id], collectionIds: [PLAYBOOK.id] }}
    />,
  );
  const dialog = openKnowledge();
  fireEvent.click(within(dialog).getByRole("button", { name: "Handbook" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add knowledge" }));
  expect(cards()).toEqual(["Customer research", "Linear", "Sales playbook", "Handbook"]);

  fireEvent.click(within(block()).getByRole("button", { name: "Remove Sales playbook" }));

  expect(cards()).toEqual(["Customer research", "Linear", "Handbook"]);
  expect(screen.getByLabelText("Tools picked")).toHaveTextContent(new RegExp(`^${LINEAR.id}$`));
  expect(screen.getByLabelText("Skills picked")).toHaveTextContent(new RegExp(`^${RESEARCH.id}$`));
});

// fails if: a Collection the agent knows loses its name when the list of Collections could not be read, or a mark
it("when the Collections are not read, the agent's keep their names and the block says why", () => {
  const unknown = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a6f9";
  render(
    <Block
      collections="failed"
      agent={{ ...ATLAS, collections: [{ id: PLAYBOOK.id, name: "Sales playbook" }] }}
      initial={{ toolIds: [], skillIds: [], collectionIds: [PLAYBOOK.id, unknown] }}
    />,
  );

  expect(cards()).toEqual(["Sales playbook", unknown]);
  expect(card("Sales playbook")).toHaveTextContent(/^Sales playbook$/);
  expect(markOf(card("Sales playbook"))).toBe("collection");
  expect(within(block()).getByRole("alert")).toHaveTextContent(
    /^Couldn't read the Collections you can see\. Open the editor again; the agent keeps the ones it has\.$/,
  );
});

// fails if: the block offers its buttons before the Collections are read
it("while the Collections are read, shows only a placeholder", () => {
  render(<Block collections={undefined} />);

  expect(block().querySelector('[data-slot="skeleton"]')).not.toBeNull();
  expect(within(block()).queryByRole("button")).toBeNull();
});

// fails if: knowledge the person cannot read is not said, or its names reach them (ADR-0082)
it.each([
  [1, "a Collection"],
  [2, "2 Collections"],
])("an agent with %i Collection(s) the person cannot read says so", (count, words) => {
  render(<Block agent={{ ...ATLAS, hiddenCollectionCount: count }} />);

  expect(within(block()).getByRole("alert")).toHaveTextContent(
    `Needs access you don't have: this agent knows ${words} you can't read, so you can't save it. Ask an Owner for access.`,
  );
});

// fails if: an agent whose knowledge the person reads in full says it needs access
it("an agent whose Collections the person reads says nothing about access", () => {
  render(<Block agent={ATLAS} />);

  expect(within(block()).queryByRole("alert")).toBeNull();
});

// fails if: someone who reads no Collection gets an empty catalog, an Owner gets no way to create one, or a member a
// link to a page they get Page not found on (#647)
it.each([
  [true, ["Library → Collections"]],
  [false, []],
])("reading no Collection, Add knowledge says where they come from (Owner: %s)", (canOpenLibrary, links) => {
  const opened: string[] = [];
  render(<Block canOpenLibrary={canOpenLibrary} go={(path) => opened.push(path)} />);
  const dialog = openKnowledge();

  expect(within(dialog).queryByRole("list", { name: "Collections" })).toBeNull();
  expect(
    within(dialog)
      .queryAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(links);
  if (canOpenLibrary) {
    expect(within(dialog).getByText(/^No Collections you can read in Acme yet\./)).toHaveTextContent(
      "No Collections you can read in Acme yet. Create one in Library → Collections, then add it here.",
    );
    expect(fireEvent.click(within(dialog).getByRole("link", { name: "Library → Collections" }))).toBe(false);
    expect(opened).toEqual([COLLECTIONS_PATH]);
  } else {
    expect(
      within(dialog).getByText(
        "No Collections you can read in Acme yet. An Owner gives you access to them in the Library.",
      ),
    ).toBeVisible();
  }
});

// fails if: the search of Add knowledge does not narrow by name, whatever its case and spaces, or is silent on no match,
// or a catalog with nothing left to add says nothing
it("Add knowledge searches by name, and says when the agent knows them all", () => {
  const { unmount } = render(<Block collections={READ} />);
  const dialog = openKnowledge();
  const search = within(dialog).getByRole("searchbox", { name: "Search Collections" });

  fireEvent.change(search, { target: { value: " HAND " } });
  expect(knowledgeOffered(dialog)).toEqual(["Handbook"]);
  expect(within(dialog).queryByRole("status")).toBeNull();
  fireEvent.change(search, { target: { value: " zebra " } });
  expect(knowledgeOffered(dialog)).toEqual([]);
  expect(within(dialog).getByRole("status")).toHaveTextContent(/^No Collection matches "zebra"\.$/);
  unmount();

  render(
    <Block
      collections={READ}
      initial={{ toolIds: [], skillIds: [], collectionIds: READ.map((collection) => collection.id) }}
    />,
  );
  expect(within(openKnowledge()).getByRole("status")).toHaveTextContent(/^This agent already knows them all\.$/);
});

// fails if: a Collection with content from two Connections shows no mark, or the mark of the wrong one
it("a Collection from two Connections shows the mark of the first data source it uses", () => {
  const mixed = {
    ...PLAYBOOK,
    items: [...HANDBOOK.items, ...PLAYBOOK.items],
  };
  render(<Block collections={[mixed]} dataSources={SOURCES} />);

  expect(markOf(within(openKnowledge()).getByRole("button", { name: "Sales playbook" }))).toBe("notion");
});

// fails if: a failed reading of the Collections offers anything to add
it("when the Collections are not read, Add knowledge offers none", () => {
  render(<Block collections="failed" />);

  expect(within(openKnowledge()).queryByRole("list", { name: "Collections" })).toBeNull();
});
