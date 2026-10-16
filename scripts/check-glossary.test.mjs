import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findForbidden, ignoreReason, isChecked, isImmutableAdr, parseGlossary } from "./check-glossary.mjs";

const script = fileURLToPath(new URL("./check-glossary.mjs", import.meta.url));

const sample = [
  "# Glossário",
  "",
  "| Termo | Definição | Nome no código | Nome na interface | Sinônimos a não usar |",
  "| --- | --- | --- | --- | --- |",
  "| Room | Conversa compartilhada. | `room` | Room | `sala`, `canal de conversa` |",
  "| run | Uma resposta de um agent. | `run` | Run | execução (palavra comum, só revisão) |",
  "| **Metis** | Agent pessoal. | `metis` | Metis | `Copilot` |",
  "",
  "## Termos a decidir",
  "",
  "| Pergunta | Recomendação |",
  "| --- | --- |",
  "| `sala` ou Room? | Room |",
].join("\n");

test("reads only the synonyms between backticks in the synonyms column", () => {
  assert.deepEqual(parseGlossary(sample), [
    { term: "Room", forbidden: ["sala", "canal de conversa"] },
    { term: "Metis", forbidden: ["Copilot"] },
  ]);
});

test("matches by whole word, case-insensitively, and reports the line", () => {
  const entries = parseGlossary(sample);
  const text = ["A Sala fica aberta.", "salada e assalariado não contam", "use o copilot; canal de conversa"];
  assert.deepEqual(findForbidden(text.join("\n"), entries), [
    { line: 1, word: "sala", term: "Room" },
    { line: 3, word: "canal de conversa", term: "Room" },
    { line: 3, word: "Copilot", term: "Metis" },
  ]);
});

test("text without a forbidden synonym produces no warning", () => {
  assert.deepEqual(findForbidden("A Room tem um log de eventos.", parseGlossary(sample)), []);
});

test("a hyphenated compound does not count; the word alone does", () => {
  const entries = [{ term: "workspace", forbidden: ["tenant"] }];
  assert.deepEqual(findForbidden("O isolamento multi-tenant é provado por teste.", entries), []);
  assert.deepEqual(findForbidden("feat/12-tenant também não", entries), []);
  assert.deepEqual(findForbidden("um tenant por organização - tenant, sempre", entries), [
    { line: 1, word: "tenant", term: "workspace" },
  ]);
  assert.equal(findForbidden("--tenant e (tenant) contam", entries).length, 1);
});

test("glossary-ignore with a reason skips the line; without a reason, the hit stays", () => {
  const entries = parseGlossary(sample);
  const text = [
    'const label = "sala"; // glossary-ignore: field name in the vendor API',
    "<!-- glossary-ignore: citação literal do sistema antigo --> a sala",
    "{/* glossary-ignore: label coming from the partner */} sala",
    "a sala // glossary-ignore",
    "a sala // glossary-ignore:",
    "a sala <!-- glossary-ignore: -->",
    "a sala // glossary-ignore: ok",
  ].join("\n");
  assert.deepEqual(findForbidden(text, entries), [
    { line: 4, word: "sala", term: "Room", missingReason: true },
    { line: 5, word: "sala", term: "Room", missingReason: true },
    { line: 6, word: "sala", term: "Room", missingReason: true },
    { line: 7, word: "sala", term: "Room", missingReason: true },
  ]);
});

test("ignoreReason returns the reason, empty when it is missing, and undefined without the comment", () => {
  assert.equal(ignoreReason("x // glossary-ignore: name imposed by the library"), "name imposed by the library");
  assert.equal(ignoreReason("<!-- glossary-ignore: citação literal -->"), "citação literal");
  assert.equal(ignoreReason("x // glossary-ignore"), "");
  assert.equal(ignoreReason("x"), undefined);
});

const realGlossary = () => parseGlossary(readFileSync(new URL("../docs/GLOSSARY.md", import.meta.url), "utf8"));

test("the repository glossary does not block common code and prose words", () => {
  // The false positives reported in the review of pull request #33.
  const lines = [
    "<form action={signIn}>",
    'type Action = { type: "add" }',
    'audit.insert({ actor, action: "member.added" })',
    "uses: pnpm/action-setup@v4",
    "O isolamento multi-tenant é provado por teste.",
    'login.endsWith("[bot]")',
    "Isto é parte integrante do contrato.",
    "Markdown é uma linguagem de marcação.",
    "Use com moderação.",
    "A invocação da activity é idempotente.",
    "Não é o GitHub Copilot.",
    "const dm = new DirectMessage()",
    "registro de acessos indevidos",
    "deixe um recado",
    "a habilidade de buscar",
    "feat/12-inbox",
  ];
  const entries = realGlossary();
  for (const line of lines) assert.deepEqual(findForbidden(line, entries), [], line);
});

test("the repository glossary still catches the unambiguous synonyms", () => {
  const entries = realGlossary();
  const cases = [
    ["A sala fica aberta.", "sala"],
    ["Cada tenant tem os seus dados.", "tenant"],
    ["O admin do workspace convida.", "admin do workspace"],
    ["A coleção é a unidade de permissão.", "coleção"],
    ["Grava no registro de auditoria.", "registro de auditoria"],
    ["A citação curta aparece acima.", "citação curta"],
    ["O chat privado com o Metis.", "chat privado"],
  ];
  for (const [line, word] of cases) {
    assert.deepEqual(
      findForbidden(line, entries).map((hit) => hit.word),
      [word],
      line,
    );
  }
});

test("the repository glossary has the column and at least one checkable synonym", () => {
  const glossary = readFileSync(new URL("../docs/GLOSSARY.md", import.meta.url), "utf8");
  assert.ok(parseGlossary(glossary).length > 0);
});

test("without --strict the command exits with 0, with or without hits", () => {
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /check:glossary: \d+ occurrence/);
});

test("the check:glossary script in package.json runs in strict mode", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(manifest.scripts["check:glossary"], /check-glossary\.mjs --strict$/);
});

test("in strict mode the repository has no forbidden synonym", () => {
  const result = spawnSync(process.execPath, [script, "--strict"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /check:glossary: 0 occurrence/);
});

// fails if: a skill installed from a third party (listed in skills-lock.json) fails the check, though it may not be edited
test("installed third-party skills are not checked; the Ágora's own skills still are", () => {
  const installed = ["retro", "writing-for-agents"];
  assert.equal(isChecked(".agents/skills/retro/SKILL.md", installed), false);
  assert.equal(isChecked(".agents/skills/writing-for-agents/SKILL-MECHANICS.md", installed), false);
  assert.equal(isChecked(".agents/skills/testes/SKILL.md", installed), true);
  assert.equal(isChecked(".agents/skills/retrospective/SKILL.md", installed), true);
  assert.equal(isChecked("docs/README.md", installed), true);
  assert.equal(isChecked("apps/web/src/components/ui/button.tsx", installed), false);
});

// fails if: the command stops reading skills-lock.json, so an installed skill with a common word fails CI again
test("the command skips the skills listed in skills-lock.json and still checks the Ágora's own skills", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-glossary-"));
  try {
    const write = (path, text) => {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    write("docs/GLOSSARY.md", sample);
    write("skills-lock.json", JSON.stringify({ version: 1, skills: { retro: {} } }));
    write(".agents/skills/retro/SKILL.md", "Move each sala to the next step.\n");
    mkdirSync(join(dir, "scripts"));
    copyFileSync(script, join(dir, "scripts/check-glossary.mjs"));
    copyFileSync(
      fileURLToPath(new URL("./installed-skills.mjs", import.meta.url)),
      join(dir, "scripts/installed-skills.mjs"),
    );
    const run = () => {
      spawnSync("git", ["add", "-A"], { cwd: dir });
      return spawnSync(process.execPath, ["scripts/check-glossary.mjs", "--strict"], { cwd: dir, encoding: "utf8" });
    };
    spawnSync("git", ["init", "-q"], { cwd: dir });
    assert.equal(run().status, 0);
    write(".agents/skills/testes/SKILL.md", "Open the sala.\n");
    const own = run();
    assert.equal(own.status, 1);
    assert.match(own.stdout, /\.agents\/skills\/testes\/SKILL\.md:1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// fails if: the plural or a code identifier made with the synonym goes unnoticed
test("the plural and identifiers in camelCase, snake_case and kebab-case are caught", () => {
  const entries = realGlossary();
  const cases = [
    ["As salas ficam abertas.", "sala"],
    ["Os tenants não se enxergam.", "tenant"],
    ["const tenantId = auth.id;", "tenant"],
    ["select tenant_id from room", "tenant"],
    ["const salaId = room.id;", "sala"],
    ['<div class="tenant-id">', "tenant"],
    ["export const TENANT_ID = 1;", "tenant"],
    ["function getTenant() {}", "tenant"],
    ["room_tenant", "tenant"],
    ["As coleções do workspace.", "coleção"],
    ["const colecao = 1;", "coleção"],
    ["Os participantes da Room.", "participante"],
    ["As convocações saem por email.", "convocação"],
    ["Duas fontes citadas.", "fonte citada"],
    ["Os moderadores da Room.", "moderador"],
  ];
  for (const [line, word] of cases) {
    assert.deepEqual(
      findForbidden(line, entries).map((hit) => hit.word),
      [word],
      line,
    );
  }
});

// fails if: a synonym of several words is only caught with spaces between them, so its identifiers go unnoticed
test("a synonym of several words is caught as an identifier in camelCase, snake_case and kebab-case", () => {
  const entries = realGlossary();
  const cases = [
    ["const data_source_view = 1;", "data source view"],
    ["const dataSourceView = 1;", "data source view"],
    ["export const DATA_SOURCE_VIEWS = [];", "data source view"],
    ['<div class="data-source-view">', "data source view"],
    ["const adminDoWorkspace = owner;", "admin do workspace"],
    ["const espaco_de_trabalho = 1;", "espaço de trabalho"],
    ["function getEspacoDeTrabalho() {}", "espaço de trabalho"],
  ];
  for (const [line, word] of cases) {
    assert.deepEqual(
      findForbidden(line, entries).map((hit) => hit.word),
      [word],
      line,
    );
  }
  // The words still have to be whole: run together without a boundary, they are another identifier.
  for (const line of ["datasourceview", "admindoworkspace", "espacodetrabalho"]) {
    assert.deepEqual(findForbidden(line, entries), [], line);
  }
});

test("a word that only starts or ends like a synonym is still not caught", () => {
  const entries = realGlossary();
  for (const line of ["SALADA", "Salada", "assalariado", "multi-tenant", "MULTITENANT", "salão", "tenantless"]) {
    assert.deepEqual(findForbidden(line, entries), [], line);
  }
});

// fails if: the files where table and column names are born, or our scripts and workflows, stay out of the search
test("the search covers migrations, scripts, tests, workflows and the web's json, css and html", () => {
  const cases = [
    ["packages/domain/migrations/0001_init.sql", true],
    ["scripts/check-commits.mjs", true],
    ["scripts/smoke-images.sh", true],
    ["scripts/cloud/session-start.sh", true],
    ["tests/global-setup.ts", true],
    [".github/workflows/ci.yml", true],
    [".github/pull_request_template.md", true],
    ["apps/web/index.html", true],
    ["apps/web/src/index.css", true],
    ["apps/api/package.json", true],
    ["packages/domain/migrations/meta/_journal.json", false],
    ["scripts/check-glossary.test.mjs", false],
    ["docs/GLOSSARY.md", false],
    ["bun.lock", false],
    ["apps/web/public/logo.png", false],
  ];
  for (const [file, checked] of cases) assert.equal(isChecked(file, []), checked, file);
});

// fails if: an accepted ADR, which may not be edited, fails the check when the glossary gains a synonym it uses
test("only proposed ADRs are checked: an accepted, superseded or rejected one is immutable", () => {
  const adr = (status) => `# ADR-0010\n\nStatus: ${status}\nData: 2026-10-10\n\nA sala.\n`;
  assert.equal(isImmutableAdr("docs/adr/0010-seq.md", adr("aceita")), true);
  assert.equal(isImmutableAdr("docs/adr/0010-seq.md", adr("aceita; onde diz Redis, é o Valkey (ADR-0017)")), true);
  assert.equal(isImmutableAdr("docs/adr/0006-pnpm.md", adr("substituída por ADR-0019")), true);
  assert.equal(isImmutableAdr("docs/adr/0040-x.md", adr("rejeitada")), true);
  assert.equal(isImmutableAdr("docs/adr/0040-x.md", adr("proposta")), false);
  assert.equal(isImmutableAdr("docs/adr/0040-x.md", adr("proposta; a criação passou ao domínio (ADR-0029)")), false);
  assert.equal(isImmutableAdr("docs/adr/0040-x.md", "# ADR sem status\n\nA sala.\n"), false);
  assert.equal(isImmutableAdr("docs/adr/README.md", adr("aceita")), false);
  assert.equal(isImmutableAdr("docs/README.md", adr("aceita")), false);
});

// fails if: the command lists only the files git tracks, so a new file passes locally and fails in CI after the commit
test("the command checks a new file not yet added to git, and skips an accepted ADR", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-glossary-"));
  try {
    const write = (path, text) => {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    write("docs/GLOSSARY.md", sample);
    mkdirSync(join(dir, "scripts"));
    copyFileSync(script, join(dir, "scripts/check-glossary.mjs"));
    copyFileSync(
      fileURLToPath(new URL("./installed-skills.mjs", import.meta.url)),
      join(dir, "scripts/installed-skills.mjs"),
    );
    spawnSync("git", ["init", "-q"], { cwd: dir });
    const run = () =>
      spawnSync(process.execPath, ["scripts/check-glossary.mjs", "--strict"], { cwd: dir, encoding: "utf8" });
    write("docs/adr/0001-x.md", "# ADR-0001\n\nStatus: aceita\n\nA sala.\n");
    assert.equal(run().status, 0, run().stdout);
    write("packages/domain/src/new-file.ts", "export const salas = [];\n");
    const untracked = run();
    assert.equal(untracked.status, 1);
    assert.match(untracked.stdout, /packages\/domain\/src\/new-file\.ts:1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
