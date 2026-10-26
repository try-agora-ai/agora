import { expect, type Locator, type Page, test } from "@playwright/test";
import { stackInfo } from "./support/stack.ts";

// #488: the sign-in page measured in a real browser, which lays the page out; jsdom does not. Every control of the
// column paints from its left edge to its right edge, and each provider's button follows its brand's guidelines:
// Google's (https://developers.google.com/identity/branding-guidelines and the light, square, Android + Web button of
// its `signin-assets.zip`) and Microsoft's redlines (https://learn.microsoft.com/en-us/entra/identity-platform/howto-add-branding-in-apps).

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
  await page.setViewportSize(size);
  await page.goto(stackInfo().webUrl);
  await expect(page.getByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
}

for (const size of SIZES) {
  test(`at ${size.width} wide every control of the sign-in column paints edge to edge of the column`, async ({
    page,
  }) => {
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

    // fails if: a control paints inside the column (the email button's fill stopping at its transparent border) or
    // past it (the people of "Sign in as…" bleeding over the margin)
    expect(offsets).toEqual(expected);
  });
}

/** The computed look of a provider's button and where its mark and its label sit, in CSS pixels. */
function measureProvider(button: Locator) {
  return button.evaluate((node) => {
    const style = getComputedStyle(node);
    const box = node.getBoundingClientRect();
    const mark = node.querySelector("img")?.getBoundingClientRect();
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && !text.textContent?.trim()) text = walker.nextNode();
    if (!mark || !text) throw new Error("the button has no mark or no label");
    const range = document.createRange();
    range.selectNodeContents(text);
    const label = range.getBoundingClientRect();
    return {
      font: style.fontFamily.split(",")[0]?.replaceAll('"', "").trim(),
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      color: style.color,
      background: style.backgroundColor,
      border: `${style.borderTopWidth} ${style.borderTopColor}`,
      radius: style.borderTopLeftRadius,
      height: box.height,
      mark: { width: mark.width, height: mark.height },
      markFromEdge: mark.left - box.left,
      labelAfterMark: label.left - mark.right,
      // Within the issue's 1 px: the label's glyph box sits in its line box by the font's own ascent and descent.
      markCentred: Math.abs(mark.top + mark.height / 2 - (box.top + box.height / 2)) < 1,
      labelCentred: Math.abs(label.top + label.height / 2 - (box.top + box.height / 2)) < 1,
    };
  });
}

test("the Google button follows Google's sign-in button guidelines", async ({ page }) => {
  await openSignIn(page, SIZES[0] ?? { width: 1440, height: 900 });
  const button = page.getByRole("button", { name: "Sign in with Google" });

  // fails if: the button falls back to another font because Google Sans Medium never loaded
  const loaded = await page.evaluate(() => document.fonts.load('500 14px "Google Sans"', "Sign in with Google"));
  expect(loaded.length).toBeGreaterThan(0);
  // fails if: the button leaves Google's spec: Google Sans Medium 14/20 in #1F1F1F, white, a 1 px #747775 stroke, the
  // kit's 40 px with 4 px corners, the 20 px "G" 12 px from the edge and 10 px before the label
  expect(await measureProvider(button)).toEqual({
    font: "Google Sans",
    fontSize: "14px",
    fontWeight: "500",
    color: "rgb(31, 31, 31)",
    background: "rgb(255, 255, 255)",
    border: "1px rgb(116, 119, 117)",
    radius: "4px",
    height: 40,
    mark: { width: 20, height: 20 },
    markFromEdge: 12,
    labelAfterMark: 10,
    markCentred: true,
    labelCentred: true,
  });
});

test("the Microsoft button follows Microsoft's sign-in button redlines", async ({ page }) => {
  await openSignIn(page, SIZES[0] ?? { width: 1440, height: 900 });
  const button = page.getByRole("button", { name: "Sign in with Microsoft" });

  // fails if: the button leaves Microsoft's light redlines: Segoe UI 15 px at 600 in #5E5E5E, white, a 1 px #8C8C8C
  // border, square, 41 px high, the 19 px logo 12 px inside the border and 12 px before the label
  expect(await measureProvider(button)).toEqual({
    font: "Segoe UI",
    fontSize: "15px",
    fontWeight: "600",
    color: "rgb(94, 94, 94)",
    background: "rgb(255, 255, 255)",
    border: "1px rgb(140, 140, 140)",
    radius: "0px",
    height: 41,
    mark: { width: 19, height: 19 },
    markFromEdge: 13,
    labelAfterMark: 12,
    markCentred: true,
    labelCentred: true,
  });
});
