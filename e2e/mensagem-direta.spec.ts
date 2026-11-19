import { expect } from "@playwright/test";
import { api, bodyOf, test as collaboration, composer, conversation, messages, send } from "./support/collaboration.ts";

// ADR-0135: a direct message between two people of the workspace, each in a browser of their own; a third person of
// the same workspace never reaches it.

const test = collaboration;

test("two people talk in a direct message that a third person of the workspace cannot open", async ({ signIn }) => {
  const [igor, julia, helena] = await Promise.all([
    signIn("Igor Santos"),
    signIn("Julia Reis"),
    signIn("Helena Prado"),
  ]);
  const hello = `Hello Julia ${crypto.randomUUID().slice(0, 8)}`;

  await igor.page.getByRole("button", { name: "New direct message" }).click();
  const picker = igor.page.getByRole("dialog", { name: "New direct message" });
  await picker.getByRole("searchbox", { name: "Find a person" }).fill("Julia");
  await picker.getByRole("button", { name: /Julia Reis/ }).click();
  await expect(picker).toHaveCount(0);
  await expect(igor.page).toHaveURL(/\/rooms\/room_/);
  const path = new URL(igor.page.url()).pathname;
  await expect(igor.page.getByRole("heading", { name: "Julia Reis", exact: true })).toBeVisible();
  await send(igor.page, hello);

  await julia.page.reload();
  const julias = julia.page.getByRole("list", { name: "Direct messages" }).locator(`a[href="${path}"]`);
  await expect(julias).toContainText("Igor Santos");
  await julias.click();
  await expect(messages(julia.page).filter({ hasText: hello })).toHaveCount(1);
  await send(julia.page, "Hi Igor");
  await expect(messages(igor.page).filter({ hasText: "Hi Igor" }).last()).toBeVisible();

  await helena.page.goto(path);
  await expect(
    helena.page.getByText("This Room doesn't exist or you don't have access to it.", { exact: false }),
  ).toBeVisible();
  await expect(composer(helena.page)).toHaveCount(0);
  await expect(conversation(helena.page)).toHaveCount(0);
  await bodyOf(await api(helena, "GET", `/rooms/${path.split("/").at(-1)}/events`), 404);
});
