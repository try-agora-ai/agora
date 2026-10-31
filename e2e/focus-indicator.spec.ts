import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { test } from "./support/collaboration.ts";

// #479: the keyboard's cursor is one indicator, the prototype's outline, on every control, at 3:1 or more on the light
// pages and on the sidebar; and a filter that controls no panel does not say it is a tab.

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

/** WCAG's contrast between two rgb() colors. */
function contrast(first: string, second: string) {
  const luminance = (color: string) => {
    const [r = 0, g = 0, b = 0] = (color.match(/\d+(\.\d+)?/g) ?? []).map(Number).map((value) => {
      const channel = value / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [one, two] = [luminance(first), luminance(second)];
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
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

// fails if: the focus on the sidebar is drawn in a color under 3:1 on it, or not in the sidebar's own ring color
test("the focus indicator on the sidebar has 3:1 or more on it", async ({ signIn }) => {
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
      background: rgb(getComputedStyle(sidebar).backgroundColor),
    };
  });
  expect(colors).not.toBeNull();
  expect(contrast(colors?.outline ?? "", colors?.background ?? "")).toBeGreaterThanOrEqual(3);
  // The sidebar's own ring color, --sidebar-ring (6.8:1), not the page's blue (3.2:1).
  expect(colors?.outline).toBe("rgb(140, 169, 255)");
});

// fails if: Agents' filters say they are tabs without a panel, or a tab or filter not chosen reads under 4.5:1
test("Agents and All rooms pass axe's valid ARIA values and color contrast", async ({ signIn }) => {
  const helena = await signIn("Helena Prado");
  for (const [path, title] of [
    ["/library/agents", "Agents"],
    ["/manage/rooms", "All rooms"],
  ] as const) {
    await helena.page.goto(path);
    await expect(helena.page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    const { violations } = await new AxeBuilder({ page: helena.page })
      .withRules(["aria-valid-attr-value", "color-contrast"])
      .analyze();
    expect(
      violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(", ")}`),
      path,
    ).toEqual([]);
  }
});
