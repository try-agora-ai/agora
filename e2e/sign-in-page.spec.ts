import { expect, type Locator, type Page, test } from "@playwright/test";
import { stackInfo } from "./support/stack.ts";

// #488: the sign-in page measured in a real browser, which lays the page out; jsdom does not. Every control of the
// column, the providers' buttons included, paints from its left edge to its right edge.

/** The widths of the issue's acceptance criteria. */
const SIZES = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

/**
 * Where an element's paint starts and ends across: its border box when the border or the fill reaches it. Measured
 * once its transitions end, so a hover fill counts at its final colour.
 */
function paintedEdges(element: Locator) {
  return element.evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((animation) => animation.finished));
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const shows = (color: string) => color !== "transparent" && !/[,/]\s*0\)$/.test(color);
    const fillReachesBorder = style.backgroundClip === "border-box" && shows(style.backgroundColor);
    const inset = (side: "Left" | "Right") =>
      shows(style[`border${side}Color`]) || fillReachesBorder ? 0 : Number.parseFloat(style[`border${side}Width`]);
    return { left: rect.left + inset("Left"), right: rect.right - inset("Right") };
  });
}

async function openSignIn(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize({ width: size.width, height: size.height });
  await page.goto(stackInfo().webUrl);
  await expect(page.getByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
}

for (const size of SIZES) {
  test(`at ${size.width} wide every control of the sign-in column lines up with the column`, async ({ page }) => {
    await openSignIn(page, size);
    const column = await page.getByRole("main").locator(":scope > div").boundingBox();
    if (!column) throw new Error("the sign-in column is not laid out");

    const controls: Array<[string, Locator]> = [
      ["Sign in with Google", page.getByRole("button", { name: "Sign in with Google" })],
      ["Sign in with Microsoft", page.getByRole("button", { name: "Sign in with Microsoft" })],
      ["Email", page.getByRole("textbox", { name: "Email" })],
      ["Email me a sign-in link", page.getByRole("button", { name: "Email me a sign-in link" })],
    ];
    // The development sign-in shows its people only on hover as a filled row: measured as the pointer leaves it.
    const people = page.getByRole("region", { name: "Sign in as…" }).getByRole("button");
    await expect(people.first()).toBeVisible();
    for (const [index, person] of (await people.all()).entries()) controls.push([`Sign in as #${index + 1}`, person]);

    const offsets: Record<string, [number, number]> = {};
    const expected: Record<string, [number, number]> = {};
    for (const [name, control] of controls) {
      await control.hover();
      const edges = await paintedEdges(control);
      // Under 1 px reads as aligned: the issue's tolerance.
      const off = (value: number) => (Math.abs(value) < 1 ? 0 : Math.round(value * 100) / 100);
      offsets[name] = [off(edges.left - column.x), off(column.x + column.width - edges.right)];
      expected[name] = [0, 0];
    }
    // fails if: a control paints inside the column (a button's fill stopping at its transparent border) or past it (the
    // people of "Sign in as…" bleeding over the margin)
    expect(offsets).toEqual(expected);
  });
}
