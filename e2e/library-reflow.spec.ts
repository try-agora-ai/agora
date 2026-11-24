import { expect, test } from "@playwright/test";
import { sharedStack } from "./support/config.ts";
import { layout, openLibrary, readable } from "./support/library-reflow.ts";
import { ids, type LibraryCase, names } from "./support/library-reflow-fixtures.ts";

const surfaces: LibraryCase[] = [
  "collection",
  "editor",
  "connection",
  "tools",
  "tool",
  "files",
  "agent",
  "skill",
  "skillEditor",
];
for (const width of [320, 1440])
  for (const theme of ["light", "dark"] as const)
    for (const surface of surfaces) {
      // fails if: Library identity/content collapses, a rendered container scrolls sideways, or an action leaves the viewport.
      test(`${theme} ${width}: ${surface} keeps its identity, content and actions readable`, async ({
        browser,
        baseURL,
      }, info) => {
        const origin = baseURL ?? sharedStack().webUrl;
        const context = await browser.newContext({
          baseURL: origin,
          viewport: { width, height: width === 320 ? 720 : 900 },
          colorScheme: theme,
          reducedMotion: "reduce",
          serviceWorkers: "block",
        });
        try {
          await context.addInitScript((value) => localStorage.setItem("agora:theme", value), theme);
          const page = await context.newPage();
          const failures = await openLibrary(page, origin, surface);
          const font = await page.evaluate(() => ({
            theme: document.documentElement.dataset.theme,
            loaded: [...document.fonts].some((f) => f.status === "loaded" && f.family.includes("Figtree")),
          }));
          expect(font).toEqual({ theme, loaded: true });
          await page.screenshot({ path: info.outputPath("initial.png") });
          const heading = page
            .getByRole("heading", {
              level: surface === "agent" ? 2 : 1,
              ...(surface === "agent" ? { name: "Capabilities and knowledge" } : {}),
            })
            .first();
          await readable(heading, 100);
          const buttons =
            surface === "collection"
              ? ["Edit", "Remove"]
              : surface === "editor"
                ? ["Cancel", "Save changes"]
                : surface === "connection"
                  ? ["Edit selection", "Reconnect", "Remove"]
                  : surface === "tool"
                    ? ["Reconnect", "Remove tool"]
                    : surface === "agent"
                      ? ["Add capabilities", "Add knowledge"]
                      : [];
          for (const name of buttons) {
            const button = page.getByRole("button", { name, exact: true });
            await readable(button);
            await button.focus();
            await expect(button).toBeFocused();
            expect.soft(await page.evaluate(() => document.documentElement.scrollLeft)).toBe(0);
          }
          if (surface === "editor") {
            await readable(page.getByRole("heading", { name: "Content", exact: true }));
            await readable(page.getByRole("heading", { name: /^Selected/ }));
            await readable(
              page.getByRole("list", { name: "Content", exact: true }).getByText("Notion", { exact: true }),
            );
          }
          if (surface === "tools") {
            const row = page.getByRole("listitem", { name: names.tool, exact: true });
            await readable(row.locator("strong"), 100);
            await readable(row.getByText("Shared", { exact: true }));
            await readable(row.getByText("Active", { exact: true }));
            const open = row.getByRole("button", { name: names.tool, exact: true });
            expect.soft(await layout(page)).toEqual({ document: width, window: width, sideways: [] });
            await open.focus();
            await page.keyboard.press("Enter");
            await expect(page).toHaveURL(new RegExp(`/library/tools/${ids.tool}$`));
          }
          if (surface === "tool") {
            await readable(page.getByRole("button", { name: /^Audience:/ }));
            await readable(page.getByRole("heading", { name: /^Operations/ }));
            await readable(page.getByRole("radiogroup", { name: /^Access of / }));
          }
          if (surface === "skill") {
            const instructions = page
              .getByRole("heading", { name: "Instructions", exact: true })
              .locator("..")
              .locator("p");
            await readable(instructions, 100);
            expect.soft(await instructions.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
          }
          if (surface === "skillEditor") {
            await readable(page.locator("fieldset"), 100);
            await readable(page.locator("fieldset label"), 100);
            await readable(page.getByText("1 selected", { exact: true }));
          }
          if (surface === "files") {
            for (const row of await page
              .getByRole("list", { name: "Files", exact: true })
              .getByRole("listitem")
              .all()) {
              await readable(row.getByText((await row.getAttribute("aria-label")) ?? "", { exact: true }), 100);
              await readable(row.getByRole("button", { name: /^Remove / }), 36);
            }
          }
          expect.soft(await layout(page)).toEqual({ document: width, window: width, sideways: [] });
          await page.screenshot({ path: info.outputPath("actions.png") });
          expect(failures).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }

for (const theme of ["light", "dark"] as const)
  for (const width of [320, 1440]) {
    // fails if: Access, the default tab of a Collection, scrolls sideways or moves Remove or a person's text off the screen, a tab leaves its list or overlaps the panel, or the wide row stops being one 64 px line.
    test(`${theme} ${width}: Collection Access keeps its people and Remove reachable`, async ({
      browser,
      baseURL,
    }, info) => {
      const origin = baseURL ?? sharedStack().webUrl;
      const context = await browser.newContext({
        viewport: { width, height: 720 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      try {
        await context.addInitScript((value) => localStorage.setItem("agora:theme", value), theme);
        const page = await context.newPage();
        const failures = await openLibrary(page, origin, "collectionAccess");
        const people = page.getByRole("list", { name: "People with access", exact: true });
        const owner = people.getByRole("listitem", { name: "Ana Lima", exact: true });
        const person = people.getByRole("listitem", { name: "Bruno Costa International Research", exact: true });
        await page.screenshot({ path: info.outputPath("access.png"), fullPage: true });
        await readable(owner.getByText("Ana Lima", { exact: true }), 40);
        await readable(owner.getByText("Owners always have access"));
        await readable(person.getByText("Bruno Costa International Research", { exact: true }), 40);
        await readable(person.getByText(/^Given by Ana Lima on /));
        expect.soft(await layout(page)).toEqual({ document: width, window: width, sideways: [] });
        // #1140: four tabs wrap at 320 px; each stays on screen, inside the list, and above the panel.
        const tablist = page.getByRole("tablist");
        const tabs = tablist.getByRole("tab");
        await expect(tabs).toHaveCount(4);
        for (const tab of await tabs.all()) await readable(tab);
        const tabGeometry = await tablist.evaluate((list) => {
          const box = list.getBoundingClientRect();
          const selected = list.querySelector('[role="tab"][aria-selected="true"]');
          const panelId = selected?.getAttribute("aria-controls");
          const panel = panelId ? document.getElementById(panelId)?.getBoundingClientRect() : undefined;
          const tabs = [...list.querySelectorAll('[role="tab"]')].map((t) => t.getBoundingClientRect());
          return {
            tabsInside: tabs.every((t) => t.top >= box.top - 0.5 && t.bottom <= box.bottom + 0.5),
            listAbovePanel: panel ? box.bottom <= panel.top + 0.5 : false,
            rows: new Set(tabs.map((t) => Math.round(t.top))).size,
          };
        });
        expect.soft(tabGeometry).toEqual({ tabsInside: true, listAbovePanel: true, rows: tabGeometry.rows });
        if (width === 1440) expect.soft(tabGeometry.rows).toBe(1);
        if (width === 1440) {
          expect.soft((await owner.boundingBox())?.height).toBe(64);
          expect.soft((await person.boundingBox())?.height).toBe(64);
        }
        const remove = person.getByRole("button", { name: "Remove", exact: true });
        await readable(remove);
        await remove.focus();
        await expect(remove).toBeFocused();
        expect.soft(await layout(page)).toEqual({ document: width, window: width, sideways: [] });
        await page.keyboard.press("Enter");
        await expect(page.getByRole("alertdialog").or(page.getByRole("dialog"))).toBeVisible();
        expect(failures).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

// fails if: text beside the fixed columns of a row or header breaks at every letter at 768 px with the sidebar open; the limits are the heights of 2378a4fa, before the 320 px reflow.
for (const surface of ["files", "connection"] as const)
  test(`light 768: ${surface} does not stack its text letter by letter beside the open sidebar`, async ({
    browser,
    baseURL,
  }, info) => {
    const origin = baseURL ?? sharedStack().webUrl;
    const context = await browser.newContext({
      viewport: { width: 768, height: 900 },
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      const failures = await openLibrary(page, origin, surface);
      await expect(page.getByRole("button", { name: "Collapse sidebar", exact: true })).toBeVisible();
      await page.screenshot({ path: info.outputPath("768.png"), fullPage: true });
      const rows =
        surface === "files"
          ? await page.getByRole("list", { name: "Files", exact: true }).getByRole("listitem").all()
          : [page.getByRole("listitem", { name: names.node, exact: true })];
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect.soft((await row.boundingBox())?.height).toBeLessThanOrEqual(219);
      if (surface === "connection") {
        const header = page.getByRole("heading", { level: 1 }).locator("xpath=ancestor::header");
        expect.soft((await header.boundingBox())?.height).toBeLessThanOrEqual(269);
        for (const name of ["Edit selection", "Reconnect", "Remove"]) {
          const action = await page.getByRole("button", { name, exact: true }).boundingBox();
          expect.soft(action?.y ?? 900).toBeLessThan(900);
        }
      }
      expect(failures).toEqual([]);
    } finally {
      await context.close();
    }
  });

for (const surface of ["collections", "connections", "skills"] as const)
  for (const theme of ["light", "dark"] as const) {
    // fails if: the opt-in Tools row reflow changes the neighboring lists or makes their names/actions unreachable.
    test(`${theme} 320: ${surface} preserves the neighboring list`, async ({ browser, baseURL }) => {
      const origin = baseURL ?? sharedStack().webUrl;
      const context = await browser.newContext({ viewport: { width: 320, height: 720 }, colorScheme: theme });
      try {
        await context.addInitScript((value) => localStorage.setItem("agora:theme", value), theme);
        const page = await context.newPage();
        const failures = await openLibrary(page, origin, surface);
        await readable(page.getByRole("heading", { level: 1 }), 100);
        expect(await layout(page)).toEqual({ document: 320, window: 320, sideways: [] });
        expect(failures).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

for (const width of [320, 1440])
  for (const theme of ["light", "dark"] as const) {
    // fails if: a long Audience label extends below its option or is clipped by the menu, while a short option changes height.
    test(`${theme} ${width}: Audience keeps its full label and preserves short options`, async ({
      browser,
      baseURL,
    }, info) => {
      const origin = baseURL ?? sharedStack().webUrl;
      const context = await browser.newContext({
        viewport: { width, height: 720 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      try {
        await context.addInitScript((value) => localStorage.setItem("agora:theme", value), theme);
        const page = await context.newPage();
        const failures = await openLibrary(page, origin, "tool");
        const trigger = page.getByRole("button", { name: /^Audience:/ });
        await trigger.focus();
        await page.keyboard.press("Enter");
        const menu = page.getByRole("menu");
        await expect(menu).toBeVisible();
        const option = page.getByRole("menuitemradio", { name: names.collection, exact: true });
        await expect(option).toHaveAttribute("aria-checked", "true");
        const measured = await option.evaluate((element) => {
          const box = (r: DOMRect) => ({
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
          });
          const bounds = box(element.getBoundingClientRect());
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          const text: ReturnType<typeof box>[] = [];
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.textContent?.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            text.push(...[...range.getClientRects()].map(box));
          }
          const beyond = (outer: ReturnType<typeof box>, r: ReturnType<typeof box>) =>
            r.left < outer.left - 1 ||
            r.right > outer.right + 1 ||
            r.top < outer.top - 1 ||
            r.bottom > outer.bottom + 1;
          const clips: ReturnType<typeof box>[] = [];
          for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            const css = getComputedStyle(parent);
            if (/hidden|clip|auto|scroll/.test(css.overflowY)) clips.push(box(parent.getBoundingClientRect()));
          }
          return {
            bounds,
            text,
            outsideOption: text.some((r) => beyond(bounds, r)),
            outsideClip: text.some((r) => clips.some((clip) => beyond(clip, r))),
          };
        });
        await info.attach("Audience geometry", {
          body: JSON.stringify(measured, null, 2),
          contentType: "application/json",
        });
        await page.screenshot({ path: info.outputPath("audience.png") });
        expect.soft(measured.text.length).toBeGreaterThan(0);
        expect.soft(measured.outsideOption).toBe(false);
        expect.soft(measured.outsideClip).toBe(false);
        const short = await page.getByRole("menuitemradio", { name: "Workspace", exact: true }).boundingBox();
        // #1310: 35 px in the base scale, 39.375 in the interface role a menu reads.
        expect(short?.height).toBe(39.375);
        await page.keyboard.press("Escape");
        await expect(trigger).toBeFocused();
        await expect(trigger).toHaveAccessibleName(`Audience: ${names.collection}`);
        expect(failures).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

for (const surface of ["allRooms", "runs", "addTool"] as const)
  for (const width of [320, 1440])
    for (const theme of ["light", "dark"] as const) {
      // fails if: the shared selector changes a short option's height (35 px in the base scale), trigger width, selected value or keyboard dismissal.
      test(`${theme} ${width}: ${surface} preserves its shared selector`, async ({ browser, baseURL }, info) => {
        const origin = baseURL ?? sharedStack().webUrl;
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        try {
          await context.addInitScript((value) => localStorage.setItem("agora:theme", value), theme);
          const page = await context.newPage();
          const failures = await openLibrary(page, origin, surface);
          const trigger = page.getByRole("button", {
            name: surface === "allRooms" ? "Room: All rooms" : surface === "runs" ? /^Period:/ : "Audience: Workspace",
            exact: true,
          });
          const before = await trigger.boundingBox();
          const selected = await trigger.getAttribute("aria-label");
          await trigger.focus();
          await page.keyboard.press("Enter");
          const menu = page.getByRole("menu");
          await expect(menu).toBeVisible();
          await menu.evaluate(async (element) => {
            await new Promise<void>((done) => requestAnimationFrame(() => done()));
            await Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished));
          });
          const short = page.getByRole("menuitemradio", {
            name: surface === "allRooms" ? "All rooms" : surface === "runs" ? "Last 7 days" : "Workspace",
            exact: true,
          });
          // #1310: 35 px in the base scale, 39.375 in the interface role a menu reads.
          expect((await short.boundingBox())?.height).toBe(39.375);
          await page.screenshot({ path: info.outputPath("shared-selector.png") });
          await page.keyboard.press("Escape");
          await expect(trigger).toBeFocused();
          expect(await trigger.getAttribute("aria-label")).toBe(selected);
          expect((await trigger.boundingBox())?.width).toBe(before?.width);
          expect(failures).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
