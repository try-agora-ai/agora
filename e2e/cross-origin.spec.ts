import { createServer, type Server } from "node:http";
import { expect, test } from "@playwright/test";
import { stackInfo } from "./support/stack.ts";

// #322: a page of another origin of the same site, open in the browser of a person signed in to the app, posts a form
// that would archive an agent (audit I1). The app is on localhost at one port and the page at another: the same site,
// so the browser sends the session cookie, SameSite=Lax and all, and only the Origin tells the two apart.

/** A page that posts itself, with no field, to `action` as soon as it loads, the way an attacker's page would. */
function startAttackerPage(action: string): Promise<{ url: string; server: Server }> {
  const html = `<!doctype html><form id="f" method="post" action="${action}"></form><script>f.submit()</script>`;
  const server = createServer((_, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(html);
  });
  return new Promise((resolve) => {
    server.listen(0, () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({ url: `http://localhost:${port}/`, server });
    });
  });
}

test("a form from another origin of the same site carries the cookie and does not archive the agent", async ({
  browser,
}) => {
  const { webUrl } = stackInfo();
  const context = await browser.newContext({ baseURL: webUrl });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("button", { name: /^Helena Prado/ }).click();
  await expect(page.getByRole("navigation", { name: "Sidebar" })).toBeVisible();
  const atlasOf = async () => {
    const response = await context.request.get(`${webUrl}/api/agents`);
    expect(response.status()).toBe(200);
    const agents: { agents: Array<{ id: string; name: string; archived: boolean }> } = await response.json();
    const atlas = agents.agents.find((agent) => agent.name === "Atlas");
    if (!atlas) throw new Error("the demo data has no Atlas");
    return atlas;
  };
  const atlas = await atlasOf();
  const action = `${webUrl}/api/agents/${atlas.id}/archive`;
  const attacker = await startAttackerPage(action);

  try {
    const posted = page.waitForRequest((request) => request.url() === action && request.method() === "POST");
    const answered = page.waitForResponse((response) => response.url() === action);
    await page.goto(attacker.url);

    // fails if: the browser holds the cookie back, so this journey would not prove the API refuses it
    const request = await posted;
    expect(await request.headerValue("cookie")).toContain("session_token");
    expect(await request.headerValue("origin")).toBe(new URL(attacker.url).origin);
    // fails if: the API takes the change from the other origin with the person's cookie
    expect((await answered).status()).toBe(403);
    expect((await atlasOf()).archived).toBe(false);
  } finally {
    attacker.server.close();
    // Should the API ever let it through, the journeys after this one still find Atlas as the demo wrote it.
    if ((await atlasOf()).archived) {
      await context.request.post(`${webUrl}/api/agents/${atlas.id}/restore`, {
        headers: { origin: new URL(webUrl).origin },
        data: {},
      });
    }
    await context.close();
  }
});
