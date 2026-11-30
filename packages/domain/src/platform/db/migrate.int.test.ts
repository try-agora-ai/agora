import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { expect, it, onTestFinished } from "vitest";
import { createScratchDatabase, missingDatabase } from "../../testing/index.ts";
import { tcpProxy } from "../../testing/tcp-proxy.ts";
import { testWorker } from "../../testing/worker.ts";
import { applyMigrations, ensureDatabase, MigrationRefusedError, MissingDatabaseError } from "./migrate.ts";

function migrationsDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "agora-migrations-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

async function query<T extends pg.QueryResultRow>(databaseUrl: string, text: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return (await client.query<T>(text)).rows;
  } finally {
    await client.end();
  }
}

const appliedNames = async (databaseUrl: string) =>
  (await query<{ name: string }>(databaseUrl, "select name from agora_migrations order by name")).map((r) => r.name);

// fails if: the repository migrations do not run on an empty database or are not recorded
it("the real migrations build the database from scratch and record each one in the control table", async () => {
  const databaseUrl = await createScratchDatabase();

  const result = await applyMigrations({ databaseUrl });

  const all = [
    "0000_init.sql",
    "0001_identity.sql",
    "0002_rooms.sql",
    "0003_room_event.sql",
    "0004_room_member_soft_delete.sql",
    "0005_invites.sql",
    "0006_agent_catalog.sql",
    "0007_default_room.sql",
    "0008_room_renamed.sql",
    "0009_audit_entry.sql",
    "0010_room_agents.sql",
    "0011_run.sql",
    "0012_run_outcome.sql",
    "0013_run_limits.sql",
    "0014_run_record.sql",
    "0015_run_cancelled.sql",
    "0016_run_retry.sql",
    "0017_collections.sql",
    "0018_library_connection.sql",
    "0019_room_collection.sql",
    "0020_oauth_connection.sql",
    "0021_oauth_reconnect.sql",
    "0022_connection_credential_grant.sql",
    "0023_connection_full_load_pending.sql",
    "0024_room_permissions_version.sql",
    "0025_room_member_suspended.sql",
    "0026_output_check.sql",
    "0027_room_entry_access.sql",
    "0028_run_permissions_version.sql",
    "0029_run_origin_collection_ids.sql",
    "0030_gate_audit.sql",
    "0031_source_removal.sql",
    "0032_tools.sql",
    "0033_agent_version_tool.sql",
    "0034_tool_refusal_date.sql",
    "0035_approvals.sql",
    "0036_approval_pending_room.sql",
    "0037_stop_run.sql",
    "0038_tool_oauth.sql",
    "0039_skills.sql",
    "0040_run_tool_call.sql",
    "0041_personal_tool_accounts.sql",
    "0042_tool_account_refusal.sql",
    "0043_personal_tool_account_audit.sql",
    "0044_room_archived.sql",
    "0045_account_requests.sql",
    "0046_agent_version_collection.sql",
    "0047_room_collection_agent.sql",
    "0048_agent_access_request.sql",
    "0049_room_agent_suspended.sql",
    "0050_personal_conversation.sql",
    "0051_metis_personal_chat.sql",
    "0052_real_hannibal_king.sql",
    "0053_collection_audience.sql",
    "0054_creation_proposal_events.sql",
    "0055_company_collection.sql",
    "0056_collection_folder.sql",
    "0057_workspace_agent_creation.sql",
    "0058_workspace_manager_role.sql",
    "0059_company_marker.sql",
    "0060_collection_groups.sql",
    "0061_collection_grant_group_index.sql",
    "0062_access_request_room_and_agent.sql",
    "0063_workspace_domain.sql",
    "0064_model_settings.sql",
    "0065_governance_groups.sql",
    "0066_room_memory.sql",
    "0067_room_event_text_search.sql",
    "0068_memory_system_admission.sql",
    "0069_memory_evidence_constraint.sql",
    "0070_memory_contested_version.sql",
    "0071_room_memory_maintenance.sql",
    "0072_clean_the_order.sql",
    "0073_memory_propagation_lineage.sql",
    "0074_collection_memory_weekly_digest.sql",
    "0075_room_summary_bounded_progress.sql",
    "0076_room_memory_pending_sources.sql",
    "0077_clumsy_lizard.sql",
    "0078_launch_pack_reply_rating.sql",
    "0079_launch_pack_onboarding.sql",
    "0080_launch_pack_steering.sql",
    "0081_launch_pack_routines.sql",
    "0082_launch_pack_push.sql",
    "0083_launch_pack_push_revoked.sql",
    "0084_meet_calls.sql",
    "0085_signup_invites.sql",
    "0086_tricky_agent_brand.sql",
    "0087_workspace_features.sql",
    "0088_model_subscriptions.sql",
    "0089_direct_messages.sql",
    "0090_user_photo.sql",
    "0091_user_photo_removed.sql",
    "0092_call_livekit.sql",
    "0093_call_zoom_teams.sql",
    "0094_call_transcription_paused.sql",
    "0095_curly_epoch.sql",
    "0096_amazing_tyrannus.sql",
    "0097_easy_colonel_america.sql",
    "0098_agent_version_system_change.sql",
    "0099_retired_models_move.sql",
    "0100_messy_beast.sql",
    "0101_storage_snapshot.sql",
    "0102_credit_ledger.sql",
    "0103_usage_event.sql",
    "0104_workspace_plan.sql",
    "0105_billing_customer.sql",
    "0106_usage_debit.sql",
    "0107_workspace_plan_past_due.sql",
    "0108_room_turn_taking.sql",
    "0109_usage_event_outside_run.sql",
    "0110_call_usage.sql",
    "0111_run_plan_held.sql",
    "0112_credit_warning.sql",
    "0113_auto_top_up.sql",
    "0114_agent_credit_cap.sql",
    "0115_spend_pause.sql",
    "0116_tool_prefix.sql",
    "0117_operation_search_feature.sql",
    "0118_tool_request.sql",
    "0119_tool_operation_refresh.sql",
    "0120_lifecycle_email.sql",
    "0121_tool_access_levels.sql",
    "0122_company_for_every_agent.sql",
    "0123_trial_claim.sql",
    "0124_agent_talk_audience.sql",
    "0125_team_rooms.sql",
    "0126_wandering_donald_blake.sql",
    "0127_first_access_steps.sql",
  ];
  expect(result.applied).toEqual(all);
  expect(await appliedNames(databaseUrl)).toEqual(all);
});

// fails if: the second run reapplies a migration already recorded
it("running twice neither fails nor reapplies anything", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({ "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);" });

  const first = await applyMigrations({ databaseUrl, migrationsDir: dir });
  const second = await applyMigrations({ databaseUrl, migrationsDir: dir });

  expect(first.applied).toEqual(["0000_things.sql"]);
  expect(second.applied).toEqual([]);
  expect(await appliedNames(databaseUrl)).toEqual(["0000_things.sql"]);
});

// fails if: what a migration says with RAISE NOTICE (#1309: the agents moved per workspace) is lost, or is told of
// another file
it("returns each migration's notices with the file that raised them", async () => {
  const databaseUrl = await createScratchDatabase();
  const notice = (text: string) => `DO $$ BEGIN RAISE NOTICE '${text}'; END $$;`;
  const dir = migrationsDir({
    "0000_quiet.sql": "CREATE TABLE things (id integer PRIMARY KEY);",
    "0001_tells.sql": `${notice("first")}\n--> statement-breakpoint\n${notice("second")}`,
    "0002_once_more.sql": notice("third"),
  });

  const first = await applyMigrations({ databaseUrl, migrationsDir: dir });
  const second = await applyMigrations({ databaseUrl, migrationsDir: dir });

  expect(first.notices).toEqual([
    { migration: "0001_tells.sql", message: "first" },
    { migration: "0001_tells.sql", message: "second" },
    { migration: "0002_once_more.sql", message: "third" },
  ]);
  expect(second.notices).toEqual([]);
});

// fails if: the advisory lock is gone and simultaneous appliers apply the same file twice
it("six simultaneous appliers on an empty database all succeed and record each file once", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({
    "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);",
    "0001_add_label.sql": "ALTER TABLE things ADD COLUMN label text;",
    "0002_add_note.sql": "ALTER TABLE things ADD COLUMN note text;",
  });

  const results = await Promise.all(
    Array.from({ length: 6 }, () => applyMigrations({ databaseUrl, migrationsDir: dir })),
  );

  expect(results.flatMap((r) => r.applied).sort()).toEqual([
    "0000_things.sql",
    "0001_add_label.sql",
    "0002_add_note.sql",
  ]);
  expect(await appliedNames(databaseUrl)).toEqual(["0000_things.sql", "0001_add_label.sql", "0002_add_note.sql"]);
});

// fails if: the order comes from the file system instead of the names
it("applies in name order files created in another order, each depending on the one before", async () => {
  const databaseUrl = await createScratchDatabase();
  // Each file renames the column the one before it created: any other order fails.
  const files: Record<string, string> = {};
  for (const step of [5, 2, 7, 0, 3, 6, 1, 4]) {
    files[`000${step}_step.sql`] =
      step === 0 ? "CREATE TABLE chain (c0 integer);" : `ALTER TABLE chain RENAME COLUMN c${step - 1} TO c${step};`;
  }
  const dir = migrationsDir(files);

  const result = await applyMigrations({ databaseUrl, migrationsDir: dir });

  expect(result.applied).toEqual([
    "0000_step.sql",
    "0001_step.sql",
    "0002_step.sql",
    "0003_step.sql",
    "0004_step.sql",
    "0005_step.sql",
    "0006_step.sql",
    "0007_step.sql",
  ]);
});

// fails if: the next run applies anything but the file added since the last one
it("applies in name order and, on the next run, only the new file", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({
    "0001_add_label.sql": "ALTER TABLE things ADD COLUMN label text;",
    "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);",
  });
  await applyMigrations({ databaseUrl, migrationsDir: dir });
  writeFileSync(join(dir, "0002_add_note.sql"), "ALTER TABLE things ADD COLUMN note text;");

  const result = await applyMigrations({ databaseUrl, migrationsDir: dir });

  expect(result.applied).toEqual(["0002_add_note.sql"]);
  const columns = await query<{ column_name: string }>(
    databaseUrl,
    "select column_name from information_schema.columns where table_name = 'things' order by ordinal_position",
  );
  expect(columns.map((c) => c.column_name)).toEqual(["id", "label", "note"]);
});

// fails if: a migration that breaks midway leaves half applied or gets recorded
it("a failing migration is rolled back entirely and is not recorded", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({
    "0000_broken.sql": "CREATE TABLE half (id integer);\n--> statement-breakpoint\nSELECT * FROM does_not_exist;",
  });

  await expect(applyMigrations({ databaseUrl, migrationsDir: dir })).rejects.toThrow(/0000_broken\.sql/);

  const tables = await query<{ tablename: string }>(
    databaseUrl,
    "select tablename from pg_tables where schemaname = 'public' and tablename = 'half'",
  );
  expect(tables).toEqual([]);
  expect(await appliedNames(databaseUrl)).toEqual([]);
});

// fails if: an already applied file can be edited without anyone noticing
it("rejects an already applied file whose content changed", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({ "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);" });
  await applyMigrations({ databaseUrl, migrationsDir: dir });
  writeFileSync(join(dir, "0000_things.sql"), "CREATE TABLE things (id bigint PRIMARY KEY);");

  await expect(applyMigrations({ databaseUrl, migrationsDir: dir })).rejects.toThrow(/0000_things\.sql/);
});

// fails if: a new file that sorts before the last applied one is applied out of order, or anything is applied
it("refuses a pending file that sorts before the last applied one, naming it, and applies nothing", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({ "0002_applied.sql": "CREATE TABLE things (id integer PRIMARY KEY);" });
  await applyMigrations({ databaseUrl, migrationsDir: dir });
  writeFileSync(join(dir, "0001_late.sql"), "CREATE TABLE late (id integer);");
  writeFileSync(join(dir, "0003_next.sql"), "CREATE TABLE next (id integer);");

  const refusal = applyMigrations({ databaseUrl, migrationsDir: dir });

  await expect(refusal).rejects.toThrow(MigrationRefusedError);
  await expect(refusal).rejects.toThrow(
    "Migration 0001_late.sql is pending but sorts before 0002_applied.sql, which is already applied. Rename it so it sorts after 0002_applied.sql.",
  );
  expect(await appliedNames(databaseUrl)).toEqual(["0002_applied.sql"]);
});

// fails if: a migration recorded as applied can vanish from the folder without anyone noticing
it("refuses to run when an applied file is no longer in the folder, naming it", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({
    "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);",
    "0001_gone.sql": "CREATE TABLE gone (id integer);",
  });
  await applyMigrations({ databaseUrl, migrationsDir: dir });
  rmSync(join(dir, "0001_gone.sql"));
  writeFileSync(join(dir, "0002_next.sql"), "CREATE TABLE next (id integer);");

  const refusal = applyMigrations({ databaseUrl, migrationsDir: dir });

  await expect(refusal).rejects.toThrow(MigrationRefusedError);
  await expect(refusal).rejects.toThrow(
    `Migration 0001_gone.sql is recorded in agora_migrations but is not in ${dir}. Restore the file: an applied migration is never deleted.`,
  );
  expect(await appliedNames(databaseUrl)).toEqual(["0000_things.sql", "0001_gone.sql"]);
});

// fails if: a folder without migrations (a wrong MIGRATIONS_DIR) counts as success
it("refuses a folder without .sql files, naming the path, and records nothing", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({ "README.md": "not a migration" });

  const refusal = applyMigrations({ databaseUrl, migrationsDir: dir });

  await expect(refusal).rejects.toThrow(MigrationRefusedError);
  await expect(refusal).rejects.toThrow(
    `No .sql migration files in ${dir}. Point MIGRATIONS_DIR at the folder with the migrations.`,
  );
  const control = await query(databaseUrl, "select 1 from pg_tables where tablename = 'agora_migrations'");
  expect(control).toEqual([]);
});

// fails if: a folder that does not exist fails with a bare ENOENT instead of the refusal that names it
it("refuses a folder that does not exist, naming the path", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = join(migrationsDir({}), "missing");

  await expect(applyMigrations({ databaseUrl, migrationsDir: dir })).rejects.toThrow(
    `No .sql migration files in ${dir}. Point MIGRATIONS_DIR at the folder with the migrations.`,
  );
});

// fails if: the file with the marker runs inside a transaction (CREATE INDEX CONCURRENTLY refuses)
it("a file marked as no-transaction creates a valid concurrent index", async () => {
  const databaseUrl = await createScratchDatabase();
  const dir = migrationsDir({
    "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY, label text);",
    "0001_label_index.sql": "-- agora:no-transaction\nCREATE INDEX CONCURRENTLY things_label_idx ON things (label);",
  });

  await applyMigrations({ databaseUrl, migrationsDir: dir });

  const index = await query<{ indisvalid: boolean }>(
    databaseUrl,
    "select indisvalid from pg_index where indexrelid = 'things_label_idx'::regclass",
  );
  expect(index).toEqual([{ indisvalid: true }]);
});

/** The maintenance database of the server in `databaseUrl`, from which databases are created and looked up. */
function maintenanceUrl(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.pathname = "/postgres";
  return url.toString();
}

const databaseExists = async (databaseUrl: string, name: string): Promise<boolean> =>
  (await query(maintenanceUrl(databaseUrl), `select 1 from pg_database where datname = '${name}'`)).length === 1;

// fails if: a database created by someone else between the existence check and CREATE DATABASE (42P04) is an error
it("a database created by someone else after the check and before the creation counts as already created", async () => {
  const target = missingDatabase();
  // The proxy holds the second connection, the one that creates, until the database exists: the first one has
  // already found it missing.
  const proxy = await tcpProxy(target.url, {
    beforeConnect: async (n) => {
      if (n === 2) await query(maintenanceUrl(target.url), `CREATE DATABASE ${target.name}`); // the name is built by missingDatabase
    },
  });
  try {
    const created = await ensureDatabase(proxy.url);

    expect(created).toBe(false);
    expect(await databaseExists(target.url, target.name)).toBe(true);
  } finally {
    await proxy.close();
  }
});

// fails if: simultaneous creations of the same database race and some fail with 42P04 or 23505
it("five simultaneous creations and applications of a missing database all succeed and apply each file once", async () => {
  const target = missingDatabase();
  const dir = migrationsDir({ "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);" });

  const results = await Promise.all(
    Array.from({ length: 5 }, async () => {
      const created = await ensureDatabase(target.url);
      const { applied } = await applyMigrations({ databaseUrl: target.url, migrationsDir: dir });
      return { created, applied };
    }),
  );

  expect(results.filter((r) => r.created)).toHaveLength(1);
  expect(results.flatMap((r) => r.applied)).toEqual(["0000_things.sql"]);
  expect(await appliedNames(target.url)).toEqual(["0000_things.sql"]);
});

// fails if: applying to a missing database creates it, or fails without saying which database is missing
it("applying to a database that does not exist is refused by name and creates nothing", async () => {
  const target = missingDatabase();
  const dir = migrationsDir({ "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);" });

  const refusal = applyMigrations({ databaseUrl: target.url, migrationsDir: dir });

  await expect(refusal).rejects.toThrow(MissingDatabaseError);
  await expect(refusal).rejects.toMatchObject({ database: target.name });
  expect(await databaseExists(target.url, target.name)).toBe(false);
});

// fails if: with no database in the URL, the refusal names a database other than the one Postgres was asked for
it("a URL without a database is refused with the name the driver connects to, the user's", async () => {
  const url = new URL(testWorker().adminUrl);
  url.pathname = "";
  const dir = migrationsDir({ "0000_things.sql": "CREATE TABLE things (id integer PRIMARY KEY);" });

  const refusal = applyMigrations({ databaseUrl: url.toString(), migrationsDir: dir });

  // The test servers (compose.yaml, CI) have no database named after the user.
  await expect(refusal).rejects.toMatchObject({ database: url.username });
});
