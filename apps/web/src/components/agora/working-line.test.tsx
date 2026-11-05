import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WorkingLine } from "./working-line.tsx";

const line = () => screen.queryByRole("status", { name: "Agents working" });

const agent = (name: string, text = "is writing…") => ({ key: name, name, text });

// fails if: agents share a line, or the line shows with nobody
it.each([
  [[], null],
  [["Atlas"], ["Atlas is writing…"]],
  [
    ["Atlas", "Iris"],
    ["Atlas is writing…", "Iris is writing…"],
  ],
])("with %j working there is one line per agent", (names, rows) => {
  render(<WorkingLine agents={names.map((name) => agent(name))} placement="inline" />);

  if (rows === null) expect(line()).toBeNull();
  else
    expect(
      Array.from(line()?.querySelectorAll("[data-run]") ?? [], (row) => row.querySelector("p")?.textContent),
    ).toEqual(rows);
});

// fails if: Stop goes to the wrong run, or anyone without the action is offered it
it("each line's Stop stops its own run, and without the action there is none", () => {
  const stop = vi.fn();
  render(<WorkingLine agents={[{ ...agent("Atlas"), onStop: stop }, agent("Iris")]} placement="inline" />);

  expect(screen.getAllByRole("button", { name: "Stop" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(stop).toHaveBeenCalledOnce();
});

// fails if: inline the line loses the agent where its reply will show, or pinned it loses its frame (pen.dev
// Placement=Pinned)
it("inline, the line shows the agent where the reply will be; pinned, it sits in its own frame", () => {
  const { rerender } = render(<WorkingLine agents={[agent("Atlas")]} placement="pinned" />);
  expect(line()).toHaveAttribute("data-placement", "pinned");
  expect(line()?.querySelector('[data-slot="avatar"]')).toBeNull();

  rerender(<WorkingLine agents={[agent("Atlas")]} placement="inline" />);
  expect(line()).toHaveAttribute("data-placement", "inline");
  expect(line()?.querySelector('[data-slot="avatar"]')).toHaveAttribute("data-kind", "agent");
});
