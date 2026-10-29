import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { assertRootReadLogs, chooseSourceRoot } from "./connections.ts";
import { observeRootReads } from "./root-diagnostics.ts";

// This tests the journey helper, not the product: a browser fixture deliberately makes a retry hide the error.
// fails if: a failed roots reading turns green because the helper clicks the dialog's recovery button
test("source selection refuses a failed roots reading even when retrying would recover", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    let attached = 0;
    observeRootReads(page.context(), async () => {
      attached += 1;
    });
    await page.setContent(`
      <main><div><h1>Connections</h1></div></main>
      <div role="dialog" aria-label="Choose what to sync from Notion">
        <div role="alert"><button id="retry">Try again</button></div>
        <label hidden><input type="checkbox" aria-label="Handbook">Handbook</label>
        <button id="save">Start syncing</button>
      </div>
      <script>
        document.querySelector('#retry').onclick = () => {
          document.querySelector('[role="alert"]').remove();
          document.querySelector('label').hidden = false;
        };
        document.querySelector('#save').onclick = () => document.querySelector('[role="dialog"]').remove();
      </script>
    `);

    await assert.rejects(chooseSourceRoot(page, "Notion", "Handbook"));
    assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 1);
    assert.equal(await page.getByRole("checkbox", { name: "Handbook" }).isVisible(), false);
    assert.equal(attached, 1, "A failed tree wait must attach the roots diagnostic");
  } finally {
    await browser.close();
  }
});

// fails if: an internal roots error is ignored because a later reading rendered the tree
test("source readings reject an internal error even when a later roots request succeeds", () => {
  const log = [
    {
      msg: "request completed",
      path: "/library/connections/:connectionId/roots",
      status: 500,
      requestId: "failed-read",
    },
    {
      msg: "request completed",
      path: "/library/connections/:connectionId/roots",
      status: 200,
      requestId: "later-read",
    },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");
  assert.throws(() => assertRootReadLogs(log));
});

// fails if: intentional errors from other routes are mistaken for a failed roots reading
test("source readings accept successful roots and ignore errors from other routes", () => {
  const log = [
    { msg: "request completed", path: "/rooms/:roomId/messages", status: 500 },
    { msg: "request completed", path: "/library/connections/:connectionId/roots", status: 200 },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");
  assert.doesNotThrow(() => assertRootReadLogs(log));
});
