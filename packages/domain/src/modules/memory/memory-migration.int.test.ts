import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { expect, it, onTestFinished } from "vitest";
import { applyMigrations } from "../../platform/db/migrate.ts";
import { createScratchDatabase } from "../../testing/worker.ts";

// fails if: upgrading the previous human-only schema changes a confirmer, text or time, or invents system provenance
it("migrates an existing human confirmation without attributing it to the system", async () => {
  const databaseUrl = await createScratchDatabase();
  const source = fileURLToPath(new URL("../../../migrations/", import.meta.url));
  const old = mkdtempSync(join(tmpdir(), "agora-memory-legacy-"));
  onTestFinished(() => rmSync(old, { recursive: true, force: true }));
  for (const file of readdirSync(source).filter((name) => name.endsWith(".sql") && name < "0068_"))
    copyFileSync(join(source, file), join(old, file));
  await applyMigrations({ databaseUrl, migrationsDir: old });
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const [person, workspace, room, memory] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await client.query('insert into "user" (id, name, email) values ($1, $2, $3)', [person, "Ada", "ada@legacy.test"]);
    await client.query("insert into workspace (id, name, slug) values ($1, $2, $3)", [workspace, "Legacy", "legacy"]);
    await client.query(
      "insert into room (id, workspace_id, name, created_by, created_at) values ($1, $2, $3, $4, $5)",
      [room, workspace, "Launch", person, "2026-10-01T00:00:00Z"],
    );
    await client.query(
      `insert into memory_item (id, workspace_id, scope, room_id, kind, statement, valid_from, recorded_at, status, source_seqs, source_kind, proposed_by_type, proposed_by_id, confirmed_by, confirmed_at, statement_hash, created_at)
      values ($1, $2, 'room', $3, 'decision', 'The original human decision', $5, $5, 'active', '{1}', 'manual', 'user', $4, $4, $5, 'legacy-hash', $5)`,
      [memory, workspace, room, person, "2026-10-01T00:00:00Z"],
    );
    await applyMigrations({ databaseUrl });
    const result = await client.query(
      "select statement, confirmed_by, confirmed_at, proposed_by_type, proposed_by_id, admission from memory_item where workspace_id = $1 and id = $2",
      [workspace, memory],
    );
    expect(result.rows).toEqual([
      {
        statement: "The original human decision",
        confirmed_by: person,
        confirmed_at: new Date("2026-10-01T00:00:00Z"),
        proposed_by_type: "user",
        proposed_by_id: person,
        admission: null,
      },
    ]);
  } finally {
    await client.end();
  }
});
