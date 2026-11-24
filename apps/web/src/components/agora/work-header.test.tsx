import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkHeader } from "./work-header.tsx";

const ONLINE = [
  { userId: "user_1", name: "Ana Souza" },
  { userId: "user_2", name: "Bruno Lima" },
  { userId: "user_3", name: "Maya Costa" },
  { userId: "user_4", name: "Dan Reis" },
];

// fails if: Context=Work shows a Room's buttons, or the title is not the page's heading
it("outside a Room the header is the title alone", () => {
  render(<WorkHeader context="Work" title="Work" />);

  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Work");
  expect(screen.queryAllByRole("button")).toEqual([]);
});

const closedSettings = { settingsOpen: false, toggleSettings: vi.fn() };

// fails if: the name goes back to a chevron that promises a menu, or stops opening Room details
it("in a Room, the name opens Room details without an arrow", () => {
  const toggleSettings = vi.fn();
  render(
    <WorkHeader context="Room" title="launch-plan" online={[]} settingsOpen={false} toggleSettings={toggleSettings} />,
  );

  expect(screen.getByRole("heading", { level: 1, name: "launch-plan" })).toBeVisible();
  const name = screen.getByRole("button", { name: "launch-plan" });
  expect(name.querySelector("svg")).toBeNull();
  expect(name).toHaveAttribute("aria-expanded", "false");
  expect(name).toHaveAttribute("title", "Open Room details");
  fireEvent.click(name);

  expect(toggleSettings).toHaveBeenCalledTimes(1);
  expect(toggleSettings).toHaveBeenCalledWith(name);
});

// fails if: the name keeps saying "Open" with the panel open, or does not expose that it is open
it("with Room details open, the name says it closes them", () => {
  render(<WorkHeader context="Room" title="launch-plan" online={[]} settingsOpen toggleSettings={vi.fn()} />);

  const name = screen.getByRole("button", { name: "launch-plan" });
  expect(name).toHaveAttribute("aria-expanded", "true");
  expect(name).toHaveAttribute("title", "Close Room details");
});

// fails if: a Room name cut by the narrower column (#1310: 1280 px with Room details open) hides the rest of it, or a
// name that fits loses the button's "Open Room details" hint to a tooltip of the name
it("a cut Room name shows the whole of it on hover, and a whole one keeps the action's hint", () => {
  const title = "Product planning and launch readiness across teams";
  render(<WorkHeader context="Room" title={title} online={[]} {...closedSettings} />);
  const text = screen.getByText(title);
  const widths = (scroll: number, client: number) => {
    Object.defineProperty(text, "scrollWidth", { configurable: true, value: scroll });
    Object.defineProperty(text, "clientWidth", { configurable: true, value: client });
  };

  widths(423, 404);
  fireEvent.pointerEnter(text);
  expect(text).toHaveAttribute("title", title);

  widths(404, 404);
  fireEvent.pointerEnter(text);
  expect(text).not.toHaveAttribute("title");
  expect(screen.getByRole("button", { name: title })).toHaveAttribute("title", "Open Room details");
});

// fails if: the panel control is not the last thing on the right, has no name, or does not show the open state
it("the panel icon on the right names Room details and shows whether they are open", () => {
  const toggleSettings = vi.fn();
  const { rerender } = render(
    <WorkHeader
      context="Room"
      title="launch-plan"
      online={ONLINE}
      settingsOpen={false}
      toggleSettings={toggleSettings}
    />,
  );

  const closed = screen.getByRole("button", { name: "Room details" });
  expect(screen.getAllByRole("button").at(-1)).toBe(closed);
  expect(closed).toHaveAttribute("aria-expanded", "false");
  const closedIcon = closed.querySelector("svg")?.innerHTML;
  expect(closedIcon).toBeTruthy();
  fireEvent.click(closed);
  expect(toggleSettings).toHaveBeenCalledTimes(1);
  expect(toggleSettings).toHaveBeenCalledWith(closed);

  rerender(
    <WorkHeader context="Room" title="launch-plan" online={ONLINE} settingsOpen toggleSettings={toggleSettings} />,
  );
  const open = screen.getByRole("button", { name: "Room details" });
  expect(open).toHaveAttribute("aria-expanded", "true");
  expect(open.querySelector("svg")?.innerHTML).toBeTruthy();
  expect(open.querySelector("svg")?.innerHTML).not.toBe(closedIcon);
});

/** The icon, focused as the browser would say: `:focus-visible` is its call, on the keyboard or not; jsdom has none. */
function focusIcon(settingsOpen: boolean, focusVisible: boolean) {
  // jsdom has no ResizeObserver, and the tooltip measures its arrow with one.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    },
  );
  render(
    <WorkHeader context="Room" title="launch-plan" online={[]} settingsOpen={settingsOpen} toggleSettings={vi.fn()} />,
  );
  const icon = screen.getByRole("button", { name: "Room details" });
  vi.spyOn(icon, "matches").mockImplementation((selector) => selector === ":focus-visible" && focusVisible);
  fireEvent.focus(icon);
}

afterEach(() => vi.unstubAllGlobals());

// fails if: a keyboard user reaching the icon is not told what it does, or is told the wrong verb
it.each([
  [false, "Open Room details"],
  [true, "Close Room details"],
])("focused from the keyboard with the panel open=%s, the icon's tooltip says %s", async (open, label) => {
  focusIcon(open, true);

  expect(await screen.findByRole("tooltip")).toHaveTextContent(label);
});

// fails if: closing the panel with the mouse, which gives the icon the focus, leaves its tooltip hanging over the Room
it("focused after a click, the icon shows no tooltip", () => {
  focusIcon(false, false);

  expect(screen.queryByRole("tooltip")).toBeNull();
});

// fails if: Online=Yes does not show three faces and the excess before the buttons, or Online=No shows the list
it("the Room header shows who else is online, three faces and the excess", () => {
  const { rerender } = render(<WorkHeader context="Room" title="launch-plan" online={ONLINE} {...closedSettings} />);

  const online = screen.getByRole("list", { name: "Online" });
  expect([...online.children].map((face) => face.getAttribute("aria-label"))).toEqual([
    "Ana Souza",
    "Bruno Lima",
    "Maya Costa",
    "1 more online",
  ]);

  rerender(<WorkHeader context="Room" title="launch-plan" online={[]} {...closedSettings} />);
  expect(screen.queryByRole("list", { name: "Online" })).toBeNull();
});
