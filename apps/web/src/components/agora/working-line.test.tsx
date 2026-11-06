import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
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

// fails if: a line without a step keeps a timer running, for a time nobody reads
it("only a line with a step counts its time", () => {
  const timer = vi.spyOn(globalThis, "setInterval");
  try {
    const { rerender } = render(<WorkingLine agents={[agent("Atlas")]} placement="inline" />);
    expect(timer).not.toHaveBeenCalled();
    rerender(<WorkingLine agents={[{ ...agent("Atlas"), startedAt: Date.now() }]} placement="inline" />);
    expect(timer).toHaveBeenCalledOnce();
  } finally {
    timer.mockRestore();
  }
});

// fails if: nobody working and nothing to dismiss still draws something
it("with no agent and no notice the line draws nothing", () => {
  const { container } = render(<WorkingLine agents={[]} placement="inline" />);
  expect(container).toBeEmptyDOMElement();
});

// fails if: agents stop stacking, inline takes the pinned frame, or pinned loses it
it("the agents stack, in a centered frame only when pinned", () => {
  applyAppStyles();
  const { rerender } = render(<WorkingLine agents={[agent("Atlas")]} placement="inline" />);
  expect(getComputedStyle(line() ?? document.body).flexDirection).toBe("column");
  expect(getComputedStyle(line() ?? document.body).alignSelf).not.toBe("center");
  rerender(<WorkingLine agents={[agent("Atlas")]} placement="pinned" />);
  expect(getComputedStyle(line() ?? document.body).alignSelf).toBe("center");
});

// fails if: a long step wraps on a narrow screen, which grows the line and moves the messages above it
it("a line stays one line tall, cutting a long step and keeping its time and Stop", () => {
  applyAppStyles();
  render(
    <WorkingLine
      agents={[
        {
          key: "Atlas",
          name: "Atlas",
          text: "is searching the Library",
          startedAt: Date.now(),
          onStop: () => undefined,
        },
      ]}
      placement="inline"
    />,
  );
  const text = screen.getByText("is searching the Library");
  const row = text.parentElement ?? document.body;
  expect(getComputedStyle(row).flexWrap).not.toBe("wrap");
  expect(getComputedStyle(text).whiteSpace).toBe("nowrap");
  expect(getComputedStyle(text).textOverflow).toBe("ellipsis");
  expect(getComputedStyle(screen.getByRole("button", { name: "Stop" })).flexShrink).toBe("0");
});
