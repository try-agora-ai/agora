import { isDeepStrictEqual } from "node:util";
import { expect, type Locator, type Page } from "@playwright/test";
import { addedToolInput, inputChecks, type LibraryCase, paths, routesFor, schemas } from "./library-reflow-fixtures.ts";

/** #844: fictional, schema-checked reads and one exact local Add tool setup; unknown requests and other writes fail closed. */
export async function openLibrary(page: Page, origin: string, surface: LibraryCase) {
  const failures: string[] = [];
  for (const check of inputChecks) schemas[check.schema].parse(check.body);
  const routes = routesFor(surface);
  await page.context().routeWebSocket("**", (socket) => socket.close());
  await page.context().route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      failures.push(`External request: ${url.origin}`);
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api")) {
      if (
        request.method() === "GET" &&
        ["document", "script", "stylesheet", "image", "font"].includes(request.resourceType())
      ) {
        await route.continue();
      } else {
        failures.push(`Non-asset request: ${request.method()} ${url.pathname}`);
        await route.abort();
      }
      return;
    }
    url.searchParams.sort();
    const runsRead =
      surface === "runs" &&
      request.method() === "GET" &&
      url.pathname === "/api/runs" &&
      [...url.searchParams.keys()].join() === "from";
    if (runsRead) schemas.WorkspaceRunsQuery.parse(Object.fromEntries(url.searchParams));
    const key = `${request.method()} ${url.pathname}${runsRead ? "" : url.search}`;
    const reply = routes[key];
    const scriptedSetup =
      surface === "addTool" && key === "POST /api/library/tools" && reply?.requestSchema !== undefined;
    if ((!scriptedSetup && request.method() !== "GET") || !reply) {
      failures.push(`Unscripted API request: ${key}`);
      await route.abort();
      return;
    }
    if (scriptedSetup && reply.requestSchema) {
      const input = schemas[reply.requestSchema].parse(request.postDataJSON());
      if (!isDeepStrictEqual(input, reply.expectedRequest)) {
        failures.push("Unexpected local Add tool setup body");
        await route.abort();
        return;
      }
    }
    schemas[reply.schema].parse(reply.body);
    await route.fulfill({ status: reply.status, contentType: "application/json", body: JSON.stringify(reply.body) });
  });
  page.on("pageerror", (error) => failures.push(error.message));
  await page.goto(`${origin}${paths[surface]}`);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeAttached();
  if (surface === "allRooms") await page.getByRole("tab", { name: "Access log", exact: true }).click();
  if (surface === "addTool") {
    await page.getByRole("button", { name: "Add tool", exact: true }).click();
    await page.getByRole("button", { name: "Add MCP server", exact: true }).click();
    await page.getByLabel("Name", { exact: true }).fill(addedToolInput.name);
    await page.getByLabel("Address", { exact: true }).fill(addedToolInput.serverUrl);
    await page.getByRole("button", { name: "Use a token instead", exact: true }).click();
    await page.getByLabel("Token", { exact: true }).fill(addedToolInput.token);
    await page.getByLabel("Account", { exact: true }).fill(addedToolInput.accountName);
    await page.getByRole("button", { name: "Set up connection", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Set up Fixture MCP", exact: true })).toBeVisible();
  }
  if (surface === "collection") await page.getByRole("tab", { name: /^Content/ }).click();
  if (surface === "agent" || surface === "skillEditor") {
    await expect(page.getByRole("form", { name: /^Edit / })).toBeVisible();
    const hide = page.getByRole("button", { name: "Hide panel", exact: true });
    if (await hide.isVisible()) await hide.click();
  }
  await expect(page.locator('[aria-busy="true"]:visible, [data-slot="skeleton"]:visible')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  expect(failures).toEqual([]);
  return failures;
}

/** Horizontal reach must be true before focusing; focus/scrollIntoView can otherwise hide sideways scroll. */
export async function readable(locator: Locator, minimumWidth = 40) {
  await expect(locator).toBeAttached();
  const geometry = await locator.evaluate((element) => {
    const r = element.getBoundingClientRect();
    return { width: r.width, left: r.left, right: r.right, window: innerWidth };
  });
  expect.soft(geometry.width).toBeGreaterThanOrEqual(minimumWidth);
  expect.soft(geometry.left).toBeGreaterThanOrEqual(0);
  expect.soft(geometry.right).toBeLessThanOrEqual(geometry.window);
}

export const layout = (page: Page) =>
  page.evaluate(() => {
    const visible = (e: HTMLElement) =>
      !e.closest('[hidden],[inert],[aria-hidden="true"]') &&
      e.getClientRects().length > 0 &&
      getComputedStyle(e).visibility !== "hidden";
    const sideways = [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((e) => {
        if (!visible(e) || e.matches("input,textarea,select")) return false;
        const css = getComputedStyle(e);
        return /auto|scroll/.test(css.overflowX) && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1;
      })
      .map((e) => `${e.tagName.toLowerCase()} ${e.scrollWidth}/${e.clientWidth}`);
    return { document: document.documentElement.scrollWidth, window: innerWidth, sideways };
  });
