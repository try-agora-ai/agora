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

type Props = ComponentProps<typeof CapabilitiesBlock>;

function Block({ initial = { toolIds: [], skillIds: [] }, ...props }: Partial<Props> & { initial?: Capabilities }) {
  const [selected, setSelected] = useState(initial);
  return (
    <>
      <CapabilitiesBlock
        tools={[LINEAR, SUPPORT]}
        skills={[RESEARCH, NOTES]}
        current={{ tools: [], skills: [] }}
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
const cards = () =>
  within(within(block()).getByRole("list", { name: "Capabilities of this agent" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

// fails if: the empty block lacks the strip or either button, or shows cards with nothing chosen
it("empty, shows the strip of logos with Add capabilities and Add knowledge", () => {
  render(<Block />);

  expect(within(block()).getByTestId("capabilities-logos")).toBeVisible();
  expect(within(block()).getByRole("button", { name: "Add capabilities" })).toBeVisible();
  expect(within(block()).getByRole("button", { name: "Add knowledge" })).toBeVisible();
  expect(within(block()).queryByRole("list", { name: "Capabilities of this agent" })).toBeNull();
});

// fails if: a logo of the strip is read aloud or takes the focus (it is decoration)
it("keeps the logos out of the focus order and of what a screen reader names", () => {
  render(<Block />);

  const strip = within(block()).getByTestId("capabilities-logos");
  const images = strip.querySelectorAll("img");
  expect(images.length).toBeGreaterThan(5);
  for (const image of images) expect(image).toHaveAttribute("alt", "");
  expect(strip).toHaveAttribute("aria-hidden", "true");
  expect(strip.querySelectorAll("a, button, input, [tabindex]")).toHaveLength(0);
});

// fails if: Add knowledge saves something, or says nothing when pressed
it("Add knowledge says it is coming soon and changes nothing", () => {
  render(<Block />);

  fireEvent.click(within(block()).getByRole("button", { name: "Add knowledge" }));

  expect(within(block()).getByRole("status")).toHaveTextContent("Knowledge for agents is coming soon.");
  expect(screen.getByLabelText("Tools picked")).toHaveTextContent("");
  expect(screen.getByLabelText("Skills picked")).toHaveTextContent("");
  expect(within(block()).queryByText(/Room/)).toBeNull();
});

// fails if: the chosen Skills and Tools do not show as cards, with what each card says, or the buttons stay in the body
it("with capabilities chosen, shows a card for each and the buttons in the header", () => {
  render(<Block initial={{ toolIds: [LINEAR.id], skillIds: [RESEARCH.id] }} />);

  expect(cards()).toEqual(["Customer research", "Linear"]);
  const skill = within(block()).getByRole("listitem", { name: "Customer research" });
  expect(skill).toHaveTextContent("When a customer is named");
  const tool = within(block()).getByRole("listitem", { name: "Linear" });
  expect(tool).toHaveTextContent("Audience: Product docs");
  expect(within(block()).queryByTestId("capabilities-logos")).toBeNull();
  const header = within(block()).getByRole("heading", { name: "Capabilities and knowledge" }).closest("header");
  if (header === null) throw new Error("The block has no header");
  expect(within(header).getByRole("button", { name: "Add capabilities" })).toBeVisible();
  expect(within(header).getByRole("button", { name: "Add knowledge" })).toBeVisible();
});

// fails if: removing a card leaves the capability on the agent's draft
it("removing a card takes the capability off the draft", () => {
  render(<Block initial={{ toolIds: [LINEAR.id, SUPPORT.id], skillIds: [RESEARCH.id] }} />);

  fireEvent.click(within(block()).getByRole("button", { name: "Remove Linear" }));
  fireEvent.click(within(block()).getByRole("button", { name: "Remove Customer research" }));

  expect(cards()).toEqual(["Support desk"]);
  expect(screen.getByLabelText("Tools picked")).toHaveTextContent(SUPPORT.id);
  expect(screen.getByLabelText("Skills picked")).toHaveTextContent("");
});

// fails if: an archived Skill the agent has is hidden, or not removable
it("an archived Skill the agent has shows as a card, to be removed", () => {
  render(<Block current={{ tools: [], skills: [OLD] }} initial={{ toolIds: [], skillIds: [OLD.id] }} />);

  expect(within(block()).getByRole("listitem", { name: "Old notes" })).toHaveTextContent(
    "Archived · keeps working for this agent",
  );
  fireEvent.click(within(block()).getByRole("button", { name: "Remove Old notes" }));
  expect(screen.getByLabelText("Skills picked")).toHaveTextContent("");
});

const openCatalog = () => {
  fireEvent.click(within(block()).getByRole("button", { name: "Add capabilities" }));
  return screen.getByRole("dialog", { name: "Add capabilities" });
};
const offered = (dialog: HTMLElement) =>
  within(within(dialog).getByRole("list", { name: "Catalog" }))
    .getAllByRole("button")
    .map((card) => card.getAttribute("aria-label"));

// fails if: the catalog does not filter by All, Skills and Tools, or offers what the agent already has
it("Add capabilities filters by All, Skills and Tools, leaving out what the agent has", () => {
  render(<Block initial={{ toolIds: [SUPPORT.id], skillIds: [] }} />);
  const dialog = openCatalog();

  expect(within(dialog).getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
  expect(offered(dialog)).toEqual(["Customer research", "Meeting notes", "Linear"]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Skills" }));
  expect(within(dialog).getByRole("button", { name: "Skills" })).toHaveAttribute("aria-pressed", "true");
  expect(offered(dialog)).toEqual(["Customer research", "Meeting notes"]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Tools" }));
  expect(offered(dialog)).toEqual(["Linear"]);
});

// fails if: the search does not narrow the catalog by name, or says nothing when nothing matches
it("Add capabilities searches by name", () => {
  render(<Block />);
  const dialog = openCatalog();

  fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search capabilities" }), {
    target: { value: "notes" },
  });
  expect(offered(dialog)).toEqual(["Meeting notes"]);
  fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search capabilities" }), {
    target: { value: "zebra" },
  });
  expect(within(dialog).getByText('No capability matches "zebra".')).toBeVisible();
});

// fails if: several capabilities cannot be added at once, the footer does not count them, or closing adds anything
it("Add capabilities adds several at once from its footer", () => {
  render(<Block />);
  let dialog = openCatalog();

  expect(within(dialog).getByRole("button", { name: "Add capabilities (0)" })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Meeting notes" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Linear" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Support desk" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Support desk" }));
  expect(within(dialog).getByRole("button", { name: "Meeting notes" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByLabelText("Tools picked")).toHaveTextContent("");

  dialog = openCatalog();
  fireEvent.click(within(dialog).getByRole("button", { name: "Meeting notes" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Linear" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add capabilities (2)" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(cards()).toEqual(["Meeting notes", "Linear"]);
  expect(screen.getByLabelText("Tools picked")).toHaveTextContent(LINEAR.id);
  expect(screen.getByLabelText("Skills picked")).toHaveTextContent(NOTES.id);
});

// fails if: a workspace without Tools nor Skills leaves the Owner no way to the Library, or links a member to a page
// they get Page not found on (#647)
it.each([
  [true, ["Library → Skills", "Library → Tools"]],
  [false, []],
])("with nothing to add, the catalog says where capabilities come from (Owner: %s)", (canOpenLibrary, links) => {
  const opened: string[] = [];
  render(<Block tools={[]} skills={[]} canOpenLibrary={canOpenLibrary} go={(path) => opened.push(path)} />);
  const dialog = openCatalog();

  expect(within(dialog).queryByRole("list", { name: "Catalog" })).toBeNull();
  expect(
    within(dialog)
      .queryAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(links);
  if (canOpenLibrary) {
    fireEvent.click(within(dialog).getByRole("link", { name: "Library → Tools" }));
    expect(opened).toEqual([TOOLS_PATH]);
  } else {
    expect(
      within(dialog).getByText("No skills or tools in Acme yet. An Owner adds them in the Library."),
    ).toBeVisible();
  }
});

// fails if: the link to Library → Skills goes elsewhere
it("the empty catalog links an Owner to Library → Skills", () => {
  const opened: string[] = [];
  render(<Block tools={[]} skills={[]} go={(path) => opened.push(path)} />);

  fireEvent.click(within(openCatalog()).getByRole("link", { name: "Library → Skills" }));
  expect(opened).toEqual([SKILLS_PATH]);
});
