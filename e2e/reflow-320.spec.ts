import { expect, type Page } from "@playwright/test";
import { api, bodyOf, test } from "./support/collaboration.ts";
import { openSidebarArea } from "./support/sidebar.ts";

// #478: at 320 px no screen scrolls sideways, and the sidebar is a drawer, opened and closed by
// keyboard; above the breakpoint the sidebar stays where it is.

const NARROW = { width: 320, height: 720 };
const WIDE = { width: 1440, height: 900 };

/**
 * How wide the document is, against the window, and every element of the page that scrolls sideways inside it (a
 * container that scrolls down scrolls sideways too, without widening the document): equal and none when nothing does.
 */
const widths = (page: Page) =>
  page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    window: window.innerWidth,
    sideways: [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((element) => {
        const { overflowX } = getComputedStyle(element);
        return (overflowX === "auto" || overflowX === "scroll") && element.scrollWidth > element.clientWidth + 1;
      })
      .map((element) => `${element.tagName.toLowerCase()} ${element.scrollWidth}/${element.clientWidth}`),
  }));

const sidebar = (page: Page) => page.getByRole("navigation", { name: "Sidebar" });
const opener = (page: Page) => page.getByRole("button", { name: "Open sidebar", exact: true });

// fails if: the Room, Agents, People, All rooms, Runs or Models (#950) is wider than a 320 px window, so the person
// scrolls sideways to read it
test("at 320 px the Room, Agents, People, All rooms, Runs and Models fit the window", async ({ signIn }) => {
  const owner = await signIn("Helena Prado");
  const { rooms } = await bodyOf<{ rooms: Array<{ id: string; name: string }> }>(
    await api(owner, "GET", "/rooms"),
    200,
  );
  const general = rooms.find((room) => room.name === "General");
  if (!general) throw new Error("The General is missing from the demo data");
  await owner.page.setViewportSize(NARROW);

  const screens: Array<[string, string, RegExp]> = [
    ["Room", `/rooms/${general.id}`, /^General$/],
    ["Agents", "/library/agents", /^Agents$/],
    ["People", "/manage/people", /^People$/],
    ["All rooms", "/manage/rooms", /^All rooms$/],
    ["Runs", "/manage/runs", /^Runs$/],
    ["Models", "/manage/models", /^Models$/],
  ];
  const measured: Record<string, { document: number; window: number }> = {};
  for (const [name, path, heading] of screens) {
    await owner.page.goto(path);
    await expect(owner.page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    measured[name] = await widths(owner.page);
  }

  expect(measured).toEqual(
    Object.fromEntries(screens.map(([name]) => [name, { document: NARROW.width, window: NARROW.width, sideways: [] }])),
  );
});

// fails if: below the breakpoint the sidebar stays in the way, cannot be opened or closed by keyboard, or the focus is
// lost when it closes
test("at 320 px the sidebar is a drawer, opened and closed by keyboard, with the focus back on its button", async ({
  signIn,
}) => {
  const owner = await signIn("Helena Prado");
  await owner.page.setViewportSize(NARROW);
  await owner.page.goto("/library/agents");

  await expect(sidebar(owner.page)).toBeHidden();
  await opener(owner.page).focus();
  await owner.page.keyboard.press("Enter");
  await expect(sidebar(owner.page)).toBeVisible();
  await expect(sidebar(owner.page).getByRole("button", { name: "Library", exact: true })).toBeVisible();
  await owner.page.keyboard.press("Escape");

  await expect(sidebar(owner.page)).toBeHidden();
  await expect(opener(owner.page)).toBeFocused();
});

// fails if: choosing a place in the drawer leaves the drawer over the page it opened
test("at 320 px a place chosen in the drawer opens with the drawer closed", async ({ signIn }) => {
  const owner = await signIn("Helena Prado");
  await owner.page.setViewportSize(NARROW);
  await owner.page.goto("/library/agents");

  await opener(owner.page).click();
  await openSidebarArea(owner.page, "Manage");

  await expect(owner.page).toHaveURL(/\/manage/);
  await expect(sidebar(owner.page)).toBeHidden();
});

// fails if: the drawer reaches the screens above the breakpoint, hiding the sidebar or adding its button
test("above the breakpoint the sidebar stays beside the page, without the drawer's button", async ({ signIn }) => {
  const owner = await signIn("Helena Prado");
  await owner.page.setViewportSize(WIDE);
  await owner.page.goto("/library/agents");

  await expect(sidebar(owner.page)).toBeVisible();
  await expect(opener(owner.page)).toHaveCount(0);
  expect(await widths(owner.page)).toEqual({ document: WIDE.width, window: WIDE.width, sideways: [] });
});
