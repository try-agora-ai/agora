import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { expect, it, onTestFinished } from "vitest";
import { applyMigrations } from "../../platform/db/migrate.ts";
import { createScratchDatabase } from "../../testing/worker.ts";

/** A workspace with its Owner, and a way to add Tools to it as they were before #1401. */
async function workspaceOf(client: pg.Client, slug: string) {
  const [person, workspace] = [randomUUID(), randomUUID()];
  await client.query('insert into "user" (id, name, email) values ($1, $2, $3)', [person, slug, `${slug}@legacy.test`]);
  await client.query("insert into workspace (id, name, slug) values ($1, $2, $3)", [workspace, slug, slug]);
  await client.query("insert into workspace_member (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')", [
    randomUUID(),
    workspace,
    person,
  ]);
  let minute = 0;
  return {
    workspace,
    async tool(name: string, serverUrl: string, accountName: string, status: "active" | "retired" = "active") {
      const [tool, connection] = [randomUUID(), randomUUID()];
      const at = new Date(Date.UTC(2026, 10, 1, 0, minute++)).toISOString();
      await client.query(
        `insert into connection (id, workspace_id, kind, name, created_at, status, connected_by, connected_at, account_id, account_name, credential_id)
        values ($1, $2, 'mcp', $3, $4, 'active', $5, $4, $6, $6, $7)`,
        [connection, workspace, name, at, person, accountName, randomUUID()],
      );
      await client.query(
        `insert into tool (id, workspace_id, connection_id, name, server_url, created_at, status, retired_by, retired_at)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          tool,
          workspace,
          connection,
          name,
          serverUrl,
          at,
          status,
          ...(status === "retired" ? [person, at] : [null, null]),
        ],
      );
      return tool;
    },
  };
}

// fails if: a Tool that exists before #1401 is left without a prefix, two of a workspace share one (a retired one
// included), the numbering crosses workspaces, the derivation differs from the code's suggestion, or a name kept from
// before (`linear__get_issue`, the oldest active Linear's, or `linear_2__get_issue`, a retired Tool's) reaches another
// Tool
it("the migration keeps the old names with their Tool and gives every other Tool a derived, numbered prefix", async () => {
  const databaseUrl = await createScratchDatabase();
  const source = fileURLToPath(new URL("../../../migrations/", import.meta.url));
  const old = mkdtempSync(join(tmpdir(), "agora-tool-prefix-legacy-"));
  onTestFinished(() => rmSync(old, { recursive: true, force: true }));
  for (const file of readdirSync(source).filter((name) => name.endsWith(".sql") && name < "0116_"))
    copyFileSync(join(source, file), join(old, file));
  await applyMigrations({ databaseUrl, migrationsDir: old });
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const acme = await workspaceOf(client, "acme");
    const globex = await workspaceOf(client, "globex");
    const custom = "https://mcp.linear.test/mcp";
    const linearApp = "https://mcp.linear.app/mcp";
    const retired = await acme.tool("Linear", custom, "bot@acme.com", "retired");
    const first = await acme.tool("Linear", custom, "bot@acme.com");
    const oauth = await acme.tool("Linear", linearApp, "Linear");
    const second = await acme.tool("Linear", custom, "ops@acme.com");
    const ours = await acme.tool("Our Linear", linearApp, "Our Linear");
    const long = await acme.tool("Notion workspace of the support team", custom, "Ana.Lima@gmail.com");
    const theirs = await globex.tool("Linear", custom, "bot@acme.com");
    // Its actions were `linear_2__<operation>`, a name no other account may take.
    const retiredNamed = await acme.tool("Linear_2", custom, "bot@acme.com", "retired");

    await applyMigrations({ databaseUrl });
    // An API from before #1401, still running during the deploy, creates a Tool without a prefix.
    const during = await acme.tool("Linear", custom, "bot@acme.com");

    const { rows } = await client.query<{ id: string; prefix: string }>("select id, prefix from tool");
    const prefixes = new Map(rows.map((row) => [row.id, row.prefix]));
    expect(
      [retired, first, oauth, second, ours, long, theirs, during, retiredNamed].map((id) => prefixes.get(id)),
    ).toEqual([
      "linear_acme",
      "linear",
      "linear_3",
      "linear_acme_2",
      "our_linear",
      "notion_works_ana_lima",
      "linear",
      "linear_acme_3",
      "linear_2",
    ]);
  } finally {
    await client.end();
  }
});
