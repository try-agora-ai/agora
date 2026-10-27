export const marks = (page) => page.evaluate(() => window.lab.marks);
export async function waitMark(page, predicate, timeout = 30000) {
  await page.waitForFunction(`window.lab.marks.some(${predicate})`, undefined, { timeout, polling: 10 });
}
export async function api(page, path, body) {
  return page.evaluate(
    async ({ path, body }) => {
      const response = await fetch(
        `/api${path}`,
        body === undefined
          ? {}
          : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      );
      if (!response.ok) throw new Error(`${path}: ${response.status}: ${await response.text()}`);
      return response.status === 204 ? null : response.json();
    },
    { path, body },
  );
}
export const checked = (result) => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
};
