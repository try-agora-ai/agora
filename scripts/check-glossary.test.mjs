import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findForbidden, ignoreReason, parseGlossary } from "./check-glossary.mjs";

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

test("lê só os sinônimos entre crases da coluna de sinônimos", () => {
  assert.deepEqual(parseGlossary(sample), [
    { term: "Room", forbidden: ["sala", "canal de conversa"] },
    { term: "Metis", forbidden: ["Copilot"] },
  ]);
});

test("acha por palavra inteira, sem diferenciar maiúsculas, com a linha", () => {
  const entries = parseGlossary(sample);
  const text = ["A Sala fica aberta.", "salada, assalariado e sala_id não contam", "use o copilot; canal de conversa"];
  assert.deepEqual(findForbidden(text.join("\n"), entries), [
    { line: 1, word: "sala", term: "Room" },
    { line: 3, word: "canal de conversa", term: "Room" },
    { line: 3, word: "Copilot", term: "Metis" },
  ]);
});

test("texto sem sinônimo proibido não gera aviso", () => {
  assert.deepEqual(findForbidden("A Room tem um log de eventos.", parseGlossary(sample)), []);
});

test("composto com hífen não conta; a palavra sozinha conta", () => {
  const entries = [{ term: "workspace", forbidden: ["tenant"] }];
  assert.deepEqual(findForbidden("O isolamento multi-tenant é provado por teste.", entries), []);
  assert.deepEqual(findForbidden("tenant-id e feat/12-tenant também não", entries), []);
  assert.deepEqual(findForbidden("um tenant por organização - tenant, sempre", entries), [
    { line: 1, word: "tenant", term: "workspace" },
  ]);
  assert.equal(findForbidden("--tenant e (tenant) contam", entries).length, 1);
});

test("glossary-ignore com motivo pula a linha; sem motivo, a ocorrência continua", () => {
  const entries = parseGlossary(sample);
  const text = [
    'const label = "sala"; // glossary-ignore: nome do campo na API do fornecedor',
    "<!-- glossary-ignore: citação literal do sistema antigo --> a sala",
    "{/* glossary-ignore: rótulo vindo do parceiro */} sala",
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

test("ignoreReason devolve o motivo, vazio quando falta, e undefined sem o comentário", () => {
  assert.equal(ignoreReason("x // glossary-ignore: nome imposto pela biblioteca"), "nome imposto pela biblioteca");
  assert.equal(ignoreReason("<!-- glossary-ignore: citação literal -->"), "citação literal");
  assert.equal(ignoreReason("x // glossary-ignore"), "");
  assert.equal(ignoreReason("x"), undefined);
});

const realGlossary = () => parseGlossary(readFileSync(new URL("../docs/GLOSSARY.md", import.meta.url), "utf8"));

test("o glossário do repositório não trava palavras comuns de código e de texto", () => {
  // Os falsos positivos apontados na revisão do pull request #33.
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

test("o glossário do repositório continua pegando os sinônimos inequívocos", () => {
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

test("o glossário do repositório tem a coluna e ao menos um sinônimo conferível", () => {
  const glossary = readFileSync(new URL("../docs/GLOSSARY.md", import.meta.url), "utf8");
  assert.ok(parseGlossary(glossary).length > 0);
});

test("sem --strict o comando sai com 0, com ou sem ocorrências", () => {
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /check:glossary: \d+ ocorrência/);
});

test("o script check:glossary do package.json roda em modo estrito", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(manifest.scripts["check:glossary"], /check-glossary\.mjs --strict$/);
});

test("em modo estrito o repositório não tem sinônimo proibido", () => {
  const result = spawnSync(process.execPath, [script, "--strict"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /check:glossary: 0 ocorrência/);
});
