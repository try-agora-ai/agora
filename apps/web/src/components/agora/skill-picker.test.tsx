import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { SKILLS_PATH } from "@/lib/route.ts";
import { SkillPicker } from "./skill-picker.tsx";

const RESEARCH = {
  id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Customer research",
  description: "Findings",
};
const NOTES = { id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2", name: "Meeting notes", description: "Summaries" };
const OLD = { id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3", name: "Old notes", archived: true };

function Picker({ current = [], initial = [] }: { current?: Array<typeof OLD>; initial?: string[] }) {
  const [selected, setSelected] = useState(initial);
  return (
    <>
      <SkillPicker
        skills={[RESEARCH, NOTES]}
        current={current}
        selected={selected}
        onToggle={(id) => setSelected((now) => (now.includes(id) ? now.filter((other) => other !== id) : [...now, id]))}
        disabled={false}
        error={null}
        canOpenSkills
        go={() => undefined}
      />
      <output aria-label="Selected">{selected.join(",")}</output>
    </>
  );
}

const options = () =>
  within(screen.getByRole("list", { name: "Skills of the workspace" }))
    .getAllByRole("checkbox")
    .map((box) => box.closest("label")?.textContent);

// fails if: a Skill cannot be turned on and off again, or the count does not follow
it("turns a skill on and off", () => {
  render(<Picker />);

  fireEvent.click(screen.getByRole("checkbox", { name: /Customer research/ }));
  expect(screen.getByLabelText("Selected")).toHaveTextContent(RESEARCH.id);
  expect(screen.getByText("1 selected")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: /Customer research/ }));
  expect(screen.getByLabelText("Selected")).toHaveTextContent("");
});

// fails if: an archived Skill is offered to an agent that does not have it, or one the agent has is hidden
it("offers an archived skill only to the agent that has it, to take it away", () => {
  const { unmount } = render(<Picker />);
  expect(options()).toEqual(["Customer researchFindings", "Meeting notesSummaries"]);
  unmount();

  render(<Picker current={[OLD]} initial={[OLD.id]} />);
  expect(screen.getByRole("checkbox", { name: /Old notes/ })).toBeChecked();
  expect(screen.getByText("Archived · keeps working for this agent")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: /Old notes/ }));
  expect(screen.getByLabelText("Selected")).toHaveTextContent("");
});

// fails if: a workspace without Skills shows an empty list, or the Owner has no way to Library → Skills
it("without skills, points to Library → Skills", () => {
  const opened: string[] = [];
  render(
    <SkillPicker
      skills={[]}
      current={[]}
      selected={[]}
      onToggle={() => undefined}
      disabled={false}
      error={null}
      canOpenSkills
      go={(path) => opened.push(path)}
    />,
  );

  fireEvent.click(screen.getByRole("link", { name: "Library → Skills" }));
  expect(opened).toEqual([SKILLS_PATH]);
  expect(screen.queryByRole("list", { name: "Skills of the workspace" })).toBeNull();
});
