import { expect, type Page } from "@playwright/test";
import { api, bodyOf, composer, messages, test } from "./support/collaboration.ts";

// #471: what each frame shows while a Room opens: the page's title and whether a composer is on screen, painted.
async function recordFrames(page: Page) {
  await page.evaluate(() => {
    const frames: Array<{ title: string | null; composer: boolean }> = [];
    Object.assign(window, { roomFrames: frames });
    const sample = () => {
      const box = document.querySelector('textarea[aria-label="Message"]')?.getBoundingClientRect();
      frames.push({
        title: document.querySelector("h1")?.textContent ?? null,
        composer: box !== undefined && box.height > 0,
      });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}
const framesOf = (page: Page) =>
  page.evaluate(() => (window as unknown as { roomFrames: Array<{ title: string | null; composer: boolean }> }).roomFrames);

async function twoRooms(person: Parameters<typeof api>[0]) {
  const names = [`Launch ${crypto.randomUUID().slice(0, 8)}`, `Design ${crypto.randomUUID().slice(0, 8)}`];
  const [first, second] = await Promise.all(
    names.map(async (name) => bodyOf<{ id: string }>(await api(person, "POST", "/rooms", { name }), 201)),
  );
  if (!first || !second) throw new Error("two Rooms");
  await bodyOf(
    await api(person, "POST", `/rooms/${second.id}/messages`, { eventId: crypto.randomUUID(), text: "Kickoff notes" }),
    201,
  );
  return { first: { ...first, name: names[0] }, second: { ...second, name: names[1] } };
}

// fails if: choosing a Room takes its title or the composer off the screen in any frame until its messages show, or
// shows the name of the Room before; or a reading under a second shows a skeleton (#471, #111)
test("switching Rooms keeps the title and the composer on screen in every frame, and a quick one no skeleton", async ({
  signIn,
}) => {
  const julia = await signIn("Julia Reis");
  const { first, second } = await twoRooms(julia);
  await julia.page.goto(`/rooms/${first.id}`);
  await expect(composer(julia.page)).toBeVisible();
  // The Room's reading answers 900 ms late: under the second, so nothing waits on screen but the conversation.
  await julia.page.route(`**/api/rooms/${second.id}`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 900));
    await route.continue();
  });
  await recordFrames(julia.page);

  await julia.page.getByRole("navigation", { name: "Sidebar" }).getByText(second.name, { exact: true }).click();
  await expect(messages(julia.page)).toHaveText(["Kickoff notes"]);

  const frames = await framesOf(julia.page);
  const after = frames.slice(frames.findIndex((frame) => frame.title === second.name));
  expect(after.length).toBeGreaterThan(10);
  expect(frames.filter((frame) => !frame.composer || frame.title === null)).toEqual([]);
  expect(after.filter((frame) => frame.title !== second.name)).toEqual([]);
  expect(await julia.page.locator('[aria-label="Loading messages"]').count()).toBe(0);
});

// fails if: coming back to "/" titles the page "Work" before the Room it reopens (#471)
test("coming back to Work titles the page with the last Room, never Work first", async ({ signIn }) => {
  const julia = await signIn("Julia Reis");
  const { second } = await twoRooms(julia);
  await julia.page.goto(`/rooms/${second.id}`);
  await expect(composer(julia.page)).toBeVisible();
  await julia.page.addInitScript(() => {
    const titles: Array<string | null> = [];
    Object.assign(window, { roomTitles: titles });
    const sample = () => {
      const title = document.querySelector("h1")?.textContent ?? null;
      if (titles.at(-1) !== title) titles.push(title);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });

  await julia.page.goto("/");
  await expect(messages(julia.page)).toHaveText(["Kickoff notes"]);

  const titles = await julia.page.evaluate(() => (window as unknown as { roomTitles: Array<string | null> }).roomTitles);
  expect(titles).not.toContain("Work");
  expect(titles.at(-1)).toBe(second.name);
});
