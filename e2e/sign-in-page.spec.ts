import { expect, type Locator, type Page, test } from "@playwright/test";
import { stackInfo } from "./support/stack.ts";

// #488: the sign-in page measured in a real browser, which lays the page out; jsdom does not. Every control of the
// column paints from its left edge to its right edge, except the two provider buttons: each draws its brand's own
// published button, at the size the brand drew it, from the column's left edge. Google's is the light, square,
// Android + Web button of https://developers.google.com/static/identity/images/signin-assets.zip; Microsoft's, the
// light "Sign in with Microsoft" SVG of https://learn.microsoft.com/en-us/entra/identity-platform/howto-add-branding-in-apps.

/** The widths of the issue's acceptance criteria, and the column's width at each (384, less the page's padding). */
const SIZES = [
  { width: 1440, height: 900, column: 384 },
  { width: 1280, height: 800, column: 384 },
  { width: 390, height: 844, column: 342 },
];

/** Each brand's published button: its SHA-256 as downloaded, and the size it is drawn at. */
const BRAND_BUTTONS = {
  "Sign in with Google": {
    sha256: "9dbc9beb1660ca4de76a724cae014be02b22ecdd8124282318f9f0362579474c",
    width: 180,
    height: 40,
  },
  "Sign in with Microsoft": {
    sha256: "e06fb6b9c489d5719260945b5b9108f12fedd77e61206229f5fdd77a060e77a8",
    width: 215,
    height: 41,
  },
} as const;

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
    // The brands' buttons keep the width the brands drew them at, from the column's left edge (the founder's call).
    expected["Sign in with Google"] = [0, size.column - 180];
    expected["Sign in with Microsoft"] = [0, size.column - 215];

    // fails if: a control paints inside the column (the email button's fill stopping at its transparent border), past
    // it (the people of "Sign in as…" bleeding over the margin), or a brand's button is stretched or moved off the edge
    expect(offsets).toEqual(expected);
  });
}

/** What a provider button draws: the asset's bytes, its own size and the size it is laid out at, in CSS pixels. */
function drawnAsset(button: Locator) {
  return button.evaluate(async (node) => {
    const images = node.querySelectorAll("img");
    const image = images[0];
    if (images.length !== 1 || !image) throw new Error("the button does not draw exactly one image");
    await image.decode();
    const bytes = await (await fetch(image.currentSrc)).arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const box = node.getBoundingClientRect();
    const drawn = image.getBoundingClientRect();
    return {
      sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(""),
      natural: { width: image.naturalWidth, height: image.naturalHeight },
      drawn: { width: drawn.width, height: drawn.height },
      button: { width: box.width, height: box.height },
      hidden: image.getAttribute("aria-hidden"),
    };
  });
}

for (const [label, brand] of Object.entries(BRAND_BUTTONS)) {
  test(`the ${label} button draws the brand's own published button, unedited and at its own size`, async ({ page }) => {
    await openSignIn(page, SIZES[0] ?? { width: 1440, height: 900, column: 384 });
    const button = page.getByRole("button", { name: label });

    // fails if: the asset is edited or swapped (its bytes leave the brand's file), stretched or squeezed, framed by a
    // border or padding of ours, or read aloud on top of the button's label
    const size = { width: brand.width, height: brand.height };
    expect(await drawnAsset(button)).toEqual({
      sha256: brand.sha256,
      natural: size,
      drawn: size,
      button: size,
      hidden: "true",
    });
  });
}

// fails if: a provider button loses its visible focus or its hover state, which the brands' assets do not draw, or
// the focus ring stops following the corners the brand drew (Google's 4 px, Microsoft's square)
test("the brands' buttons show the keyboard focus and the hover", async ({ page }) => {
  await openSignIn(page, SIZES[0] ?? { width: 1440, height: 900, column: 384 });
  const states: Record<string, { focusRing: boolean; ringCorner: string; hoverChanges: boolean }> = {};
  for (const label of Object.keys(BRAND_BUTTONS)) {
    const button = page.getByRole("button", { name: label });
    const look = () =>
      button.evaluate(async (node) => {
        await Promise.all(node.getAnimations().map((animation) => animation.finished));
        const style = getComputedStyle(node);
        return { filter: style.filter, ring: style.boxShadow, corner: style.borderTopLeftRadius };
      });
    await page.mouse.move(0, 0);
    const resting = await look();
    await button.hover();
    const hovered = await look();
    await page.mouse.move(0, 0);
    await button.focus();
    const focused = await button.evaluate((node) => node.matches(":focus-visible"));
    const focusLook = await look();
    states[label] = {
      focusRing: focused && focusLook.ring !== "none",
      ringCorner: focusLook.corner,
      hoverChanges: hovered.filter !== resting.filter,
    };
    await button.blur();
  }
  expect(states).toEqual({
    "Sign in with Google": { focusRing: true, ringCorner: "4px", hoverChanges: true },
    "Sign in with Microsoft": { focusRing: true, ringCorner: "0px", hoverChanges: true },
  });
});
