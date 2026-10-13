import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findForbidden, ignoreReason, isChecked, parseGlossary } from "./check-glossary.mjs";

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
  const text = ["A Sala fica aberta.", "salada, assalariado e sala_id não contam", "use o copilot; canal de conversa"];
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
  assert.deepEqual(findForbidden("tenant-id e feat/12-tenant também não", entries), []);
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

// fails if: third-party text in English is searched for Portuguese synonyms, or one of our skills is skipped
test("our documents and skills are searched; the locked vendor skills, copied components and the glossary are not", () => {
  const vendored = [".agents/skills/shadcn"];
  for (const file of [
    "AGENTS.md",
    ".agents/skills/README.md",
    ".agents/skills/testes/SKILL.md",
    "apps/api/src/app.ts",
  ]) {
    assert.ok(isChecked(file, vendored), file);
  }
  for (const file of [
    ".agents/skills/shadcn/SKILL.md",
    ".agents/skills/shadcn/rules/forms.md",
    "apps/web/src/components/ui/button.tsx",
    "docs/GLOSSARY.md",
    "pnpm-lock.yaml",
  ]) {
    assert.ok(!isChecked(file, vendored), file);
  }
  // A folder whose name only starts like a locked one is still ours.
  assert.ok(isChecked(".agents/skills/shadcn-nossa/SKILL.md", vendored));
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
