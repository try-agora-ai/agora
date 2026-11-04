import { expect, type Page } from "@playwright/test";
import { test } from "./support/collaboration.ts";

// #479: the keyboard's cursor is one indicator, the prototype's outline, on every control of the light pages and sidebar.

/** What the element with the focus shows: its outline, and whether a ring is drawn besides it. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement) || element === document.body) return null;
    const style = getComputedStyle(element);
    const outline = style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= 2;
    // Tailwind's rings are box shadows that spread without blur: "<color> 0px 0px 0px 3px".
    const ring = /0px 0px 0px [1-9]/.test(style.boxShadow);
    const field = element.matches("input, textarea");
    return {
      name: `${element.tagName.toLowerCase()} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 40)}"`,
      outline,
      ring,
      shown: outline || (field && (ring || style.borderColor !== "")),
    };
  });

/** Tabs through the page `times` times and returns the controls that showed no indicator, or two. */
async function tabThrough(page: Page, times: number) {
  const wrong: string[] = [];
  for (let step = 0; step < times; step++) {
    await page.keyboard.press("Tab");
    const now = await focused(page);
    if (now === null) continue;
    if (!now.shown) wrong.push(`no indicator: ${now.name}`);
    if (now.outline && now.ring) wrong.push(`two indicators: ${now.name}`);
  }
  return [...new Set(wrong)];
}

// fails if: a control Tab reaches in Work, Library or Manage shows no indicator, or the outline and a ring at once
test("every control Tab reaches in Work, Library and Manage shows one focus indicator", async ({ signIn }) => {
  const helena = await signIn("Helena Prado");
  for (const path of ["/", "/library/agents", "/manage/rooms"]) {
    await helena.page.goto(path);
    await expect(helena.page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await tabThrough(helena.page, 40), path).toEqual([]);
  }
});

// fails if: the focus on the sidebar is not drawn in the sidebar's own ring color
test("the focus indicator on the sidebar uses its own ring color", async ({ signIn }) => {
  const helena = await signIn("Helena Prado");
  await helena.page.goto("/library/agents");
  await expect(helena.page.getByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
  // The first control of the sidebar Tab reaches, after the skip link.
  for (let step = 0; step < 5; step++) {
    await helena.page.keyboard.press("Tab");
    if (await helena.page.evaluate(() => document.activeElement?.closest(".app-sidebar") != null)) break;
  }
  const colors = await helena.page.evaluate(async () => {
    const element = document.activeElement;
    const sidebar = element?.closest(".app-sidebar");
    if (!(element instanceof HTMLElement) || !sidebar) return null;
    // The outline fades in with the control's transition: its color once it settles.
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
    // As rgb, whatever space the browser computes it in.
    const rgb = (color: string) => {
      const context = document.createElement("canvas").getContext("2d");
      if (context === null) return color;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      return `rgb(${r}, ${g}, ${b})`;
    };
    return {
      outline: rgb(getComputedStyle(element).outlineColor),
    };
  });
  expect(colors).not.toBeNull();
  // The sidebar has its own ring color, --sidebar-ring.
  expect(colors?.outline).toBe("rgb(140, 169, 255)");
});
