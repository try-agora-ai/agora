import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkPrBody, exemptionFor, REQUIRED_SECTIONS } from "./check-pr-body.mjs";

const script = fileURLToPath(new URL("./check-pr-body.mjs", import.meta.url));
const template = readFileSync(new URL("../.github/pull_request_template.md", import.meta.url), "utf8");

const filled = (overrides = {}) => {
  const parts = {
    criteria: "| Critério | Estado | Prova |\n| --- | --- | --- |\n| A rota responde 200 | Verificado | `pnpm test` |",
    closing: "Closes #12",
    ...overrides,
  };
  const sections = REQUIRED_SECTIONS.map((title) =>
    title === "Critérios de aceite" ? `## ${title}\n\n${parts.criteria}` : `## ${title}\n\nTexto.`,
  );
  return `${sections.join("\n\n")}\n\n${parts.closing}\n`;
};

test("descrição completa passa", () => {
  assert.deepEqual(checkPrBody(filled()), []);
});

test("o modelo sem preencher falha: tabela sem linhas e sem número de issue", () => {
  const errors = checkPrBody(template);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /ao menos uma linha/);
  assert.match(errors[1], /Closes #N/);
});

test("o modelo traz todas as seções obrigatórias, na ordem", () => {
  const titles = [...template.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
  assert.deepEqual(titles, REQUIRED_SECTIONS);
});

test("cada seção que falta é apontada pelo nome", () => {
  for (const title of REQUIRED_SECTIONS) {
    const body = filled().replace(`## ${title}\n`, "");
    assert.ok(
      checkPrBody(body).some((error) => error.includes(`"## ${title}"`)),
      title,
    );
  }
});

test("seção fora da ordem do modelo falha", () => {
  const body = filled().replace("## Em uma frase\n\nTexto.\n\n", "").concat("\n## Em uma frase\n\nTexto.\n");
  assert.ok(checkPrBody(body).some((error) => error.includes("fora da ordem")));
});

test("título dentro de comentário HTML não conta como seção", () => {
  const body = filled().replace("## O que mudou\n\nTexto.", "<!--\n## O que mudou\n-->");
  assert.ok(checkPrBody(body).some((error) => error.includes('"## O que mudou"')));
});

test("tabela de critérios só com cabeçalho falha", () => {
  const errors = checkPrBody(filled({ criteria: "| Critério | Estado | Prova |\n| --- | --- | --- |" }));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /ao menos uma linha/);
});

test("linha de critério com a prova vazia falha e cita o critério", () => {
  for (const proof of ["", " ", "-", "—", "…", "TODO", "``"]) {
    const criteria = `| Critério | Estado | Prova |\n| --- | --- | --- |\n| Lista paginada | Verificado | ${proof} |`;
    const errors = checkPrBody(filled({ criteria }));
    assert.equal(errors.length, 1, `prova "${proof}"`);
    assert.match(errors[0], /Critério sem prova: "Lista paginada"/);
  }
});

test("linha de critério sem a terceira coluna falha", () => {
  const criteria = "| Critério | Estado | Prova |\n| --- | --- | --- |\n| Lista paginada | Verificado |";
  assert.equal(checkPrBody(filled({ criteria })).length, 1);
});

test("aceita Fixes e Resolves, e a declaração de que não há issue", () => {
  assert.deepEqual(checkPrBody(filled({ closing: "Fixes #3" })), []);
  assert.deepEqual(checkPrBody(filled({ closing: "Resolves #3" })), []);
  assert.deepEqual(checkPrBody(filled({ closing: "Sem issue associada: pedido direto do fundador." })), []);
});

test("sem Closes e sem a declaração, falha; declaração sem motivo também", () => {
  assert.equal(checkPrBody(filled({ closing: "" })).length, 1);
  assert.equal(checkPrBody(filled({ closing: "Sem issue associada:" })).length, 1);
  assert.equal(checkPrBody(filled({ closing: "Closes #N" })).length, 1);
});

test("descrição vazia ou ausente aponta todas as seções", () => {
  assert.equal(checkPrBody("").length, REQUIRED_SECTIONS.length + 1);
  assert.equal(checkPrBody(null).length, REQUIRED_SECTIONS.length + 1);
});

test("fim de linha do Windows não atrapalha", () => {
  assert.deepEqual(checkPrBody(filled().replace(/\n/g, "\r\n")), []);
});

test("dispensa automações e os pull requests anteriores ao modelo", () => {
  assert.match(exemptionFor({ number: 90, user: { login: "dependabot[bot]", type: "Bot" } }), /automação/);
  assert.match(exemptionFor({ number: 90, user: { login: "renovate[bot]", type: "User" } }), /automação/);
  assert.match(exemptionFor({ number: 24, user: { login: "alguem", type: "User" } }), /antes de o modelo/);
  assert.equal(exemptionFor({ number: 90, user: { login: "alguem", type: "User" } }), undefined);
});

test("no CI, lê a descrição do evento e sai com 1 quando ela não segue o modelo", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-pr-"));
  const run = (pullRequest) => {
    const eventPath = join(dir, "event.json");
    writeFileSync(eventPath, JSON.stringify({ pull_request: pullRequest }));
    return spawnSync(process.execPath, [script], { env: { ...process.env, GITHUB_EVENT_PATH: eventPath } });
  };
  const user = { login: "alguem", type: "User" };
  assert.equal(run({ number: 90, user, body: filled() }).status, 0);
  assert.equal(run({ number: 90, user, body: null }).status, 1);
  assert.equal(run({ number: 90, user: { login: "dependabot[bot]", type: "Bot" }, body: null }).status, 0);
});

test("pela linha de comando, lê a descrição de um arquivo", () => {
  const file = join(mkdtempSync(join(tmpdir(), "check-pr-")), "body.md");
  writeFileSync(file, filled());
  const output = execFileSync(process.execPath, [script, file], { env: { ...process.env, GITHUB_EVENT_PATH: "" } });
  assert.match(output.toString(), /segue o modelo/);
});
