import { render } from "@testing-library/react";
import type { RefObject } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { usePageFocus, usePageTitle } from "./use-page-title.ts";

// #475: the hooks on their own, on a `main` built by hand, for what the app's screens cannot tell apart: the page
// already there when they start, a ref not set yet, and what happens once they stop.

function Page({ main, path }: { main: RefObject<HTMLElement | null>; path: string }) {
  usePageTitle(main);
  usePageFocus(main, path);
  return null;
}

/** A `main` in the document with an `h1` whose text is `title`, and that text node. */
function page(title: string) {
  const main = document.createElement("main");
  const heading = document.createElement("h1");
  const text = document.createTextNode(title);
  heading.append(text);
  main.append(heading);
  document.body.append(main);
  return { main, heading, text };
}

/** Lets the MutationObserver's callbacks, queued as microtasks, run. */
const observed = () => Promise.resolve();

beforeEach(() => {
  document.title = "Before";
});

afterEach(() => {
  document.body.replaceChildren();
});

// fails if: a ref not set yet breaks the page, or once set the tab is named only on the next change of the page, or
// the text of the title changed in place does not rename the tab, or the tab follows the page after it is left
it("the tab is named from the page there at once, follows its title's text, and stops once the page is left", async () => {
  const { rerender, unmount } = render(<Page main={{ current: null }} path="/a" />);
  expect(document.title).toBe("Before");

  const { main, text } = page("Runs");
  rerender(<Page main={{ current: main }} path="/a" />);
  expect(document.title).toBe("Runs · Agora");
  text.data = "Skills";
  await observed();
  expect(document.title).toBe("Skills · Agora");

  unmount();
  text.data = "Gone";
  await observed();
  expect(document.title).toBe("Skills · Agora");
});

// fails if: a move to a page already shown waits for a change to take the focus, a ref not set yet breaks the move,
// or the focus is taken back after the person moved it
it("a move takes the focus to the title already there once, and leaves it where the person puts it next", async () => {
  const { main, heading } = page("Agents");
  const ref = { current: main };
  const { rerender } = render(<Page main={{ current: null }} path="/a" />);
  rerender(<Page main={{ current: null }} path="/b" />);
  rerender(<Page main={ref} path="/c" />);

  expect(heading).toHaveFocus();
  expect(heading).toHaveAttribute("tabindex", "-1");
  const elsewhere = document.createElement("button");
  document.body.append(elsewhere);
  elsewhere.focus();
  main.append(document.createElement("p"));
  await observed();
  expect(elsewhere).toHaveFocus();
});

// fails if: a page left before its title showed still takes the focus when the title arrives
it("a page left before its title shows does not take the focus when it arrives", async () => {
  const main = document.createElement("main");
  document.body.append(main);
  const { rerender, unmount } = render(<Page main={{ current: main }} path="/a" />);
  rerender(<Page main={{ current: main }} path="/b" />);
  unmount();

  const heading = document.createElement("h1");
  main.append(heading);
  await observed();
  expect(heading).not.toHaveFocus();
});
