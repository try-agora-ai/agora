import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findForbidden, parseGlossary } from "./check-glossary.mjs";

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
