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

// fails if: a Tool that exists before #1401 is left without a prefix, two active ones of a workspace share one, the
// numbering crosses workspaces or counts a retired Tool, or the derivation differs from the code's suggestion
it("the migration gives each existing Tool a derived prefix, numbered among the active ones of its workspace", async () => {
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
    const retired = await acme.tool("Linear", custom, "bot@acme.com", "retired");
    const first = await acme.tool("Linear", custom, "bot@acme.com");
    const second = await acme.tool("Linear", custom, "ops@acme.com");
    const oauth = await acme.tool("Our Linear", "https://mcp.linear.app/mcp", "Our Linear");
    const gmail = await acme.tool("Notion", custom, "Ana.Lima@gmail.com");
    const theirs = await globex.tool("Linear", custom, "bot@acme.com");

    await applyMigrations({ databaseUrl });

    const { rows } = await client.query<{ id: string; prefix: string }>("select id, prefix from tool");
    const prefixes = new Map(rows.map((row) => [row.id, row.prefix]));
    expect([retired, first, second, oauth, gmail, theirs].map((id) => prefixes.get(id))).toEqual([
      "linear_acme",
      "linear_acme",
      "linear_acme_2",
      "linear",
      "notion_ana_lima",
      "linear_acme",
    ]);
  } finally {
    await client.end();
  }
});
