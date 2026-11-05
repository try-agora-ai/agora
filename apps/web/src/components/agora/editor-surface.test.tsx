import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
import { EditorLayout, EditorSurface } from "./editor-surface.tsx";

// #741: the editor of an agent (and later of a Skill) as Dust's builder (journeys/dust/06-builder-sidekick.jpg): one
// surface over the whole screen, the form on the left, a side panel of tabs on the right that folds away.

function Editor({
  onClose = () => undefined,
  panel = true,
  banner,
  openTab,
}: {
  onClose?: () => void;
  panel?: boolean;
  banner?: string;
  openTab?: string;
}) {
  return (
    <EditorSurface onClose={onClose}>
      <EditorLayout
        title="Edit Atlas"
        openTab={openTab}
        banner={banner && <p role="status">{banner}</p>}
        tabs={
          panel
            ? [
                { label: "Summary", content: <p>Atlas, as people see it</p> },
                {
                  label: "Metis",
                  content: (
                    <div>
                      <p>Ask Metis for help</p>
                      <textarea aria-label="Message" />
                    </div>
                  ),
                },
              ]
            : undefined
        }
      >
        <form aria-label="Edit Atlas">
          <input aria-label="Name" />
        </form>
      </EditorLayout>
    </EditorSurface>
  );
}

/** A page with the button that opens the editor, as Library → Agents has "New agent". */
function Page() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        New agent
      </button>
      {open && <Editor onClose={() => setOpen(false)} />}
    </>
  );
}

const panel = () => screen.queryByRole("tabpanel", { name: "Summary" });

// fails if: the editor is not a dialog named by its title, or its title is not where the focus starts
it("is a dialog named by its title, which takes the focus", () => {
  render(<Editor />);

  const dialog = screen.getByRole("dialog", { name: "Edit Atlas" });
  const title = within(dialog).getByRole("heading", { level: 1, name: "Edit Atlas" });
  expect(title).toHaveFocus();
  // Focusable from a script only: Tab does not stop on it.
  expect(title).toHaveAttribute("tabindex", "-1");
  expect(within(dialog).getByRole("form", { name: "Edit Atlas" })).toBeVisible();
});

// fails if: the X or Esc does not ask the editor's owner to close it (who asks Discard changes? first)
it("the X and Esc ask to close", () => {
  let asked = 0;
  render(<Editor onClose={() => asked++} />);

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

  expect(asked).toBe(2);
});

// fails if: the panel does not start open with its tab, cannot be folded away and opened again, or says neither
it("the side panel starts open on Summary, and folds away and back", () => {
  render(<Editor />);

  expect(screen.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true");
  expect(panel()).toHaveTextContent("Atlas, as people see it");
  const hide = screen.getByRole("button", { name: "Hide panel" });
  expect(hide).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(hide);

  expect(panel()).toBeNull();
  expect(screen.queryByRole("tab")).toBeNull();
  const show = screen.getByRole("button", { name: "Show panel" });
  expect(show).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(show);

  expect(panel()).toHaveTextContent("Atlas, as people see it");
  expect(screen.queryByRole("button", { name: "Show panel" })).toBeNull();
});

// fails if: an editor without tabs shows an empty panel or a button for it
it("without tabs, has no panel", () => {
  render(<Editor panel={false} />);

  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.queryByRole("button", { name: /panel/ })).toBeNull();
});

// fails if: the page behind stays reachable while the editor is open, or the focus does not go back to what opened it
it("keeps the page behind out of reach, and gives the focus back to what opened it", async () => {
  render(<Page />);
  const opener = screen.getByRole("button", { name: "New agent" });
  opener.focus();
  fireEvent.click(opener);

  expect(screen.getByRole("dialog", { name: "Edit Atlas" })).toBeVisible();
  expect(opener.closest('[aria-hidden="true"]')).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  // Radix gives the focus back once the dialog has gone, a task later.
  await waitFor(() => expect(opener).toHaveFocus());
});

// fails if: the connection band does not show under the title (#121)
it("shows the band it is given under the title", () => {
  render(<Editor banner="Reconnecting…" />);

  expect(within(screen.getByRole("dialog")).getByRole("status")).toHaveTextContent("Reconnecting…");
});

// fails if: a narrow editor hides its panel with no way to read it or return to the form
it("a narrow editor switches between the form and its accessible panel", () => {
  applyAppStyles();
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
  try {
    render(<Editor />);
    expect(panel()).toBeNull();
    const form = screen.getByRole("form", { name: "Edit Atlas" });
    const column = form.parentElement;
    if (!column) throw new Error("The form has no column.");
    expect(getComputedStyle(column).display).toBe("flex");
    expect(getComputedStyle(column).flexDirection).toBe("column");
    expect(form).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show panel" }));
    expect(panel()).toHaveTextContent("Atlas, as people see it");
    expect(screen.queryByRole("form", { name: "Edit Atlas" })).toBeNull();
    expect(getComputedStyle(column).display).toBe("none");
    fireEvent.click(screen.getByRole("button", { name: "Hide panel" }));
    expect(screen.getByRole("form", { name: "Edit Atlas" })).toBeVisible();
    expect(getComputedStyle(column).display).toBe("flex");
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  }
});

// fails if: resizing never updates the editor, the desktop form disappears beside the panel, or a closed editor keeps its listener
it("resizing switches columns at 1024 and closing releases the resize subscription", () => {
  applyAppStyles();
  const width = window.innerWidth;
  const added = vi.spyOn(window, "addEventListener");
  const removed = vi.spyOn(window, "removeEventListener");
  try {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1023 });
    const { unmount } = render(<Editor />);
    const column = screen.getByRole("form", { name: "Edit Atlas" }).parentElement;
    if (!column) throw new Error("The form has no column.");
    expect(panel()).toBeNull();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    fireEvent(window, new Event("resize"));
    expect(panel()).toBeVisible();
    expect(screen.getByRole("form", { name: "Edit Atlas" })).toBeVisible();
    expect(getComputedStyle(column).display).toBe("flex");
    const subscription = added.mock.calls.find(([type]) => type === "resize");
    expect(subscription).toBeDefined();
    unmount();
    expect(removed).toHaveBeenCalledWith("resize", subscription?.[1]);
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    added.mockRestore();
    removed.mockRestore();
  }
});

// fails if: With Metis hides the help on narrow screens or an editor without a panel hides its form
it.each([true, false])(
  "a narrow editor opened with Metis keeps its available content visible (panel: %s)",
  (hasPanel) => {
    applyAppStyles();
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
    try {
      render(<Editor panel={hasPanel} openTab="Metis" />);
      if (hasPanel) {
        expect(screen.getByRole("tabpanel", { name: "Metis" })).toHaveTextContent("Ask Metis for help");
        expect(screen.queryByRole("form", { name: "Edit Atlas" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Hide panel" }));
      }
      const form = screen.getByRole("form", { name: "Edit Atlas" });
      expect(form).toBeVisible();
      if (!form.parentElement) throw new Error("The form has no column.");
      expect(getComputedStyle(form.parentElement).display).toBe("flex");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    }
  },
);

// fails if: the connection warning disappears together with the form while the narrow Metis panel is open
it("a narrow editor keeps its connection warning visible above the panel", () => {
  applyAppStyles();
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
  try {
    render(<Editor openTab="Metis" banner="Reconnecting…" />);
    expect(screen.getByRole("status")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting…");
    expect(screen.getByRole("tabpanel", { name: "Metis" })).toBeVisible();
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  }
});

// fails if: hiding the focused panel leaves the keyboard outside the dialog instead of on a visible control
it.each([1440, 900])("hiding the panel returns focus to Show panel at width %s", (viewportWidth) => {
  applyAppStyles();
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: viewportWidth });
  try {
    render(<Editor openTab="Metis" />);
    const hide = screen.getByRole("button", { name: "Hide panel" });
    act(() => hide.focus());
    fireEvent.click(hide);
    const show = screen.getByRole("button", { name: "Show panel" });
    expect(show).toHaveFocus();
    expect(show).toBeVisible();
    expect(show.closest('[role="dialog"]')).toBe(screen.getByRole("dialog"));
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  }
});

// fails if: crossing the breakpoint hides the focused composer without moving focus into the visible dialog
it("resizing a focused composer into a hidden panel returns focus to Show panel", () => {
  applyAppStyles();
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  try {
    render(<Editor />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Metis" }));
    act(() => screen.getByRole("textbox", { name: "Message" }).focus());
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
    fireEvent(window, new Event("resize"));
    const show = screen.getByRole("button", { name: "Show panel" });
    expect(show).toHaveFocus();
    expect(show).toBeVisible();
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  }
});

// fails if: focus recovery steals focus from a form field that remains visible when the panel closes on resize
it("resizing keeps focus in a form field that stays visible", () => {
  applyAppStyles();
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  try {
    render(<Editor />);
    const name = screen.getByRole("textbox", { name: "Name" });
    act(() => name.focus());
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
    fireEvent(window, new Event("resize"));
    expect(name).toHaveFocus();
    expect(name).toBeVisible();
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  }
});
