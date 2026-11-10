import { readdirSync, readFileSync } from "node:fs";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { expect, it } from "vitest";
import * as schema from "./schema.ts";

// fails if: a table, column, default or check of the Drizzle schema differs from what the migrations build, which the
// next `db:generate` would turn into a migration nobody asked for
it("the schema described in Drizzle is the one the migrations build", async () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const built = JSON.parse(readFileSync(new URL(last, meta), "utf8"));

  const described = generateDrizzleJson(schema, built.id);

  expect(await generateMigration(built, described)).toEqual([]);
});

// fails if: a migration is added without the snapshot `db:generate` writes beside it, so the test above compares the
// schema with the migrations before it
it("the last snapshot is the one of the last migration", () => {
  const folder = new URL("../migrations/", import.meta.url);
  const numberOf = (file: string) => file.slice(0, 4);
  const lastMigration = readdirSync(folder)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .at(-1);
  const lastSnapshot = readdirSync(new URL("meta/", folder))
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);

  expect(lastSnapshot && numberOf(lastSnapshot)).toBe(lastMigration && numberOf(lastMigration));
});

// fails if: a rule of the personal conversation (ADR-0086) leaves the database: it would be one, kept only by the code
it("the database keeps the rules of a personal conversation", () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const { tables } = JSON.parse(readFileSync(new URL(last, meta), "utf8"));

  expect(Object.keys(tables["public.room"].checkConstraints).sort()).toEqual(
    expect.arrayContaining([
      "room_deleted_personal_check",
      "room_kind_check",
      "room_personal_not_archived_check",
      "room_personal_not_default_check",
    ]),
  );
});

// fails if: a rule of Metis's identity (ADR-0086) leaves the database: one per workspace, outside the catalog's names
it("the database keeps the rules of Metis's identity", () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const { tables } = JSON.parse(readFileSync(new URL(last, meta), "utf8"));

  expect(Object.keys(tables["public.agent"].checkConstraints)).toEqual(expect.arrayContaining(["agent_origin_check"]));
  expect(tables["public.agent"].indexes.agent_workspace_id_agora_key).toMatchObject({
    isUnique: true,
    where: '"agent"."origin" = \'agora\'',
  });
});

// fails if: a rule of a Collection's folder (#911, ADR-0101) leaves the database: it would be kept only by the code
it("the database keeps the rules of a Collection's folder", () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const { tables } = JSON.parse(readFileSync(new URL(last, meta), "utf8"));
  const table = tables["public.connection"];

  expect(table.checkConstraints.connection_collection_check.value).toBe(
    `("connection"."kind" = 'collection_folder') = ("connection"."collection_id" is not null)`,
  );
  expect(table.checkConstraints.connection_kind_check.value).toContain("'collection_folder'");
  expect(table.foreignKeys.connection_collection_fk).toMatchObject({
    tableTo: "collection",
    columnsFrom: ["workspace_id", "collection_id"],
    columnsTo: ["workspace_id", "id"],
  });
  expect(table.indexes.connection_collection_id_folder_active_key).toMatchObject({
    isUnique: true,
    where: `"connection"."kind" = 'collection_folder' and "connection"."status" = 'active'`,
  });
});

// fails if: a migration renumbered after another branch's (as #757's 0049 after the 0048 of #756) keeps its old tag in
// the journal, so `db:generate` and the snapshot test above read another order than the files
it("the journal lists every migration by its file name, in order", () => {
  const folder = new URL("../migrations/", import.meta.url);
  const files = readdirSync(folder)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => file.replace(/\.sql$/, ""));
  const journal: { entries: Array<{ idx: number; tag: string }> } = JSON.parse(
    readFileSync(new URL("meta/_journal.json", folder), "utf8"),
  );

  expect(journal.entries.map((entry) => entry.tag)).toEqual(files);
  expect(journal.entries.map((entry) => entry.idx)).toEqual(files.map((_, index) => index));
});

// fails if: old Collections or grants become open/maintainers by default, nullable metadata loses its default, or a database enum check disappears
it("Collection metadata defaults and allowed audiences and grant roles are enforced by the schema", () => {
  const { tables } = generateDrizzleJson(schema);
  expect(tables["public.collection"]?.columns.description).toMatchObject({
    name: "description",
    notNull: true,
    default: "''",
  });
  expect(tables["public.collection"]?.columns.audience).toMatchObject({
    name: "audience",
    notNull: true,
    default: "'restricted'",
  });
  expect(tables["public.collection_grant"]?.columns.role).toMatchObject({
    name: "role",
    notNull: true,
    default: "'reader'",
  });
  expect(tables["public.collection"]?.checkConstraints.collection_audience_check).toEqual({
    name: "collection_audience_check",
    value: "\"collection\".\"audience\" in ('open', 'restricted')",
  });
  expect(tables["public.collection_grant"]?.checkConstraints.collection_grant_role_check).toEqual({
    name: "collection_grant_role_check",
    value: "\"collection_grant\".\"role\" in ('reader', 'maintainer')",
  });
});

// fails if: a person's own grant and a group's derived one share a uniqueness key, so losing one takes the other (ADR-0105)
it("a person holds one grant of their own and one per group to the same Collection", () => {
  const { tables } = generateDrizzleJson(schema);
  expect(tables["public.collection_grant"]?.columns.group_id).toMatchObject({ name: "group_id", notNull: false });
  const indexes = tables["public.collection_grant"]?.indexes ?? {};
  expect(indexes.collection_grant_collection_id_user_id_active_key?.where).toBe(
    '"collection_grant"."status" = \'active\' and "collection_grant"."group_id" is null',
  );
  expect(indexes.collection_grant_collection_id_user_id_group_id_active_key?.where).toBe(
    '"collection_grant"."status" = \'active\' and "collection_grant"."group_id" is not null',
  );
  expect(tables["public.collection_group_grant"]?.checkConstraints.collection_group_grant_role_check?.value).toBe(
    "\"collection_group_grant\".\"role\" in ('reader', 'maintainer')",
  );
});

// fails if: a change of group (revoking or re-roling its derived grants) has no index on the group and walks every
// active grant of the workspace (#965, ADR-0105)
it("the active grants derived from a group are indexed by workspace and group", () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const { tables } = JSON.parse(readFileSync(new URL(last, meta), "utf8"));
  const index = tables["public.collection_grant"].indexes.collection_grant_workspace_id_group_id_idx;

  expect(index).toMatchObject({
    isUnique: false,
    where: '"collection_grant"."status" = \'active\' and "collection_grant"."group_id" is not null',
  });
  expect(index.columns.map((column: { expression: string }) => column.expression)).toEqual([
    "workspace_id",
    "group_id",
  ]);
});

// fails if: the text search of a Room's history loses its index, or the index stops matching the query's expression
// or its messages, and a Room of 50 thousand messages goes back to a p95 over 200 ms (#986, ADR-0110)
it("the messages of the Room's log are indexed for the text search of its history", () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const { tables } = JSON.parse(readFileSync(new URL(last, meta), "utf8"));
  const index = tables["public.room_event"].indexes.room_event_message_text_idx;

  expect(index).toMatchObject({ method: "gin", isUnique: false, where: `"room_event"."type" = 'message.posted'` });
  expect(index.columns.map((column: { expression: string }) => column.expression)).toEqual([
    `to_tsvector('simple', "payload" ->> 'text')`,
  ]);
});

// fails if: regenerating the event constraint drops reactions or any proposal decision.
it("the database keeps proposal and reaction event types together", () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const { tables } = JSON.parse(readFileSync(new URL(last, meta), "utf8"));
  const allowed = tables["public.room_event"].checkConstraints.room_event_type_check.value;
  for (const type of ["reaction.changed", "creation.proposed", "creation.completed", "creation.declined"])
    expect(allowed).toContain(`'${type}'`);
});

// fails if: "Who can create agents" (#948) or "Who can create Skills" (#996) loses its default of Everyone or the check
// that allows only its three values
it("the database keeps who can create agents and Skills to Everyone, Owners only or groups, with Everyone by default", () => {
  const { tables } = generateDrizzleJson(schema);
  const workspace = tables["public.workspace"];

  for (const option of ["agent", "skill"]) {
    expect(workspace?.columns[`${option}_creation`]).toMatchObject({
      type: "text",
      notNull: true,
      default: "'everyone'",
    });
    expect(workspace?.checkConstraints[`workspace_${option}_creation_check`]).toEqual({
      name: `workspace_${option}_creation_check`,
      value: `"workspace"."${option}_creation" in ('everyone', 'owners', 'groups')`,
    });
  }
});

// fails if: a group can be chosen twice for the same option while active, or a removed choice blocks choosing it again
it("a group is chosen once per Governance option while the choice is active", () => {
  const { tables } = generateDrizzleJson(schema);
  const governanceGroup = tables["public.governance_group"];

  expect(governanceGroup?.indexes.governance_group_workspace_id_subject_group_id_active_key).toMatchObject({
    isUnique: true,
    where: `"governance_group"."status" = 'active'`,
  });
  expect(governanceGroup?.checkConstraints.governance_group_subject_check?.value).toBe(
    `"governance_group"."subject" in ('agents', 'skills')`,
  );
});

// fails if: the database stops accepting the Manager, or accepts a role of the workspace nobody decided (ADR-0107)
it("the database keeps the three roles of the workspace", () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const { tables } = JSON.parse(readFileSync(new URL(last, meta), "utf8"));
  expect(tables["public.workspace_member"].checkConstraints.workspace_member_role_check.value).toBe(
    "\"workspace_member\".\"role\" in ('owner', 'manager', 'member')",
  );
});

// fails if: a rule of the Company (#946) leaves the database: one active per workspace, and always open
it("the database keeps the rules of the Company", () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const { tables } = JSON.parse(readFileSync(new URL(last, meta), "utf8"));
  const collection = tables["public.collection"];

  expect(collection.checkConstraints.collection_company_open_check.value).toBe(
    `not "collection"."is_company" or "collection"."audience" = 'open'`,
  );
  expect(collection.indexes.collection_workspace_id_company_active_key).toMatchObject({
    isUnique: true,
    where: `"collection"."is_company" and "collection"."status" = 'active'`,
  });
});

// fails if: a domain could be verified by two workspaces, or added twice to one, or an entry of Security could lose its
// domain (#997, ADR-0109)
it("the database keeps a verified domain to one workspace and names it in the audit log", () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const { tables } = JSON.parse(readFileSync(new URL(last, meta), "utf8"));
  const domain = tables["public.workspace_domain"];

  const columnsOf = (index: { columns: Array<{ expression: string }> }) =>
    index.columns.map((column) => column.expression);
  expect(domain.indexes.workspace_domain_domain_verified_key).toMatchObject({
    isUnique: true,
    where: `"workspace_domain"."status" = 'active' and "workspace_domain"."verified_at" is not null`,
  });
  expect(columnsOf(domain.indexes.workspace_domain_domain_verified_key)).toEqual(["domain"]);
  expect(domain.indexes.workspace_domain_workspace_id_domain_active_key).toMatchObject({
    isUnique: true,
    where: `"workspace_domain"."status" = 'active'`,
  });
  expect(columnsOf(domain.indexes.workspace_domain_workspace_id_domain_active_key)).toEqual(["workspace_id", "domain"]);
  expect(tables["public.audit_entry"].checkConstraints.audit_entry_domain_check.value).toBe(
    `("audit_entry"."type" like 'domain.%') = ("audit_entry"."domain" is not null)`,
  );
});

// fails if: Room memory loses exact dedupe, linear versioning, human/system admission gates or lifecycle event types (ADR-0116)
it("the database keeps the rules of the Room's memory", () => {
  const meta = new URL("../migrations/meta/", import.meta.url);
  const last = readdirSync(meta)
    .filter((file) => file.endsWith("_snapshot.json"))
    .sort()
    .at(-1);
  if (last === undefined) throw new Error("no snapshot of the migrations");
  const { tables } = JSON.parse(readFileSync(new URL(last, meta), "utf8"));
  const memory = tables["public.memory_item"];

  expect(memory.indexes.memory_item_room_id_statement_hash_key).toMatchObject({
    isUnique: true,
    where: `"memory_item"."status" in ('suggested', 'active', 'suspended', 'conflicted') and "memory_item"."room_id" is not null`,
  });
  expect(memory.indexes.memory_item_supersedes_id_key).toMatchObject({
    isUnique: true,
    where: `"memory_item"."supersedes_id" is not null`,
  });
  expect(memory.checkConstraints.memory_item_active_confirmed_check.value).toBe(
    `"memory_item"."status" not in ('active', 'suspended', 'conflicted') or ("memory_item"."confirmed_by" is not null and "memory_item"."confirmed_at" is not null) or "memory_item"."proposed_by_type" = 'system'`,
  );
  expect(memory.checkConstraints.memory_item_system_author_check.value).toBe(
    `("memory_item"."proposed_by_type" = 'system') = ("memory_item"."proposed_by_id" is null)`,
  );
  const admission = memory.checkConstraints.memory_item_system_admission_check.value;
  expect(admission).toBe(
    '"memory_item"."proposed_by_type" <> \'system\' or (\n      "memory_item"."scope" = \'room\' and "memory_item"."confirmed_by" is null and "memory_item"."confirmed_at" is null and (\n        "memory_item"."content_erased_at" is not null or (\n          "memory_item"."admission" is not null and coalesce("memory_item"."admission"->>\'verdict\' = \'supported\', false)\n          and coalesce(jsonb_typeof("memory_item"."admission"->\'evidence\') = \'array\', false)\n          and coalesce(jsonb_array_length("memory_item"."admission"->\'evidence\') > 0, false)\n          and jsonb_array_length(jsonb_path_query_array("memory_item"."admission", \'$.evidence[*] ? (@.quote != "" && @.seq > 0 && @.start >= 0 && @.end > @.start && (@.author.type == "user" || @.author.type == "agent") && @.author.id != "" && @.assertedAt != "")\')) = jsonb_array_length("memory_item"."admission"->\'evidence\')\n          and coalesce(length("memory_item"."admission"->>\'validatedAt\'), 0) > 0\n          and coalesce(length("memory_item"."admission"->\'extractor\'->>\'model\'), 0) > 0\n          and coalesce(length("memory_item"."admission"->\'extractor\'->>\'version\'), 0) > 0\n          and coalesce(length("memory_item"."admission"->\'extractor\'->>\'configuration\'), 0) > 0\n          and coalesce(length("memory_item"."admission"->\'verifier\'->>\'model\'), 0) > 0\n          and coalesce(length("memory_item"."admission"->\'verifier\'->>\'version\'), 0) > 0\n          and coalesce(length("memory_item"."admission"->\'verifier\'->>\'configuration\'), 0) > 0\n          and cardinality("memory_item"."source_seqs") > 0\n        )\n      ))',
  );
  const allowed = tables["public.room_event"].checkConstraints.room_event_type_check.value;
  for (const type of [
    "memory.confirmed",
    "memory.admitted",
    "memory.superseded",
    "memory.conflicted",
    "memory.contested",
    "memory.retracted",
    "memory.erased",
  ])
    expect(allowed).toContain(`'${type}'`);
});
