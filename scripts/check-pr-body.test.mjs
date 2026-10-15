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
    criteria:
      "| Critério | Estado | Prova |\n| --- | --- | --- |\n| A rota responde 200 | Verificado | `bun run test` |",
    closing: "Closes #12",
    ...overrides,
  };
  const sections = REQUIRED_SECTIONS.map((title) =>
    title === "Critérios de aceite" ? `## ${title}\n\n${parts.criteria}` : `## ${title}\n\nTexto.`,
  );
  return `${sections.join("\n\n")}\n\n${parts.closing}\n`;
};

test("a complete description passes", () => {
  assert.deepEqual(checkPrBody(filled()), []);
});

test("the unfilled template fails: empty sections, table without rows and no issue number", () => {
  const errors = checkPrBody(template);
  // Eight empty text sections (all but the table and the reviewer's), the table and the Closes.
  assert.equal(errors.length, REQUIRED_SECTIONS.length - 2 + 2);
  assert.equal(errors.filter((error) => error.includes("is empty")).length, REQUIRED_SECTIONS.length - 2);
  assert.ok(errors.some((error) => /at least one row/.test(error)));
  assert.match(errors.at(-1), /Closes #N/);
});

test("a section with only the title, or only an HTML comment, fails and is reported by name", () => {
  for (const title of REQUIRED_SECTIONS) {
    if (title === "Critérios de aceite" || title === "Revisão independente") continue;
    for (const empty of ["", "<!-- O que passa a existir. -->", "<!--\nvárias\nlinhas\n-->\n\n", "...", "-"]) {
      const errors = checkPrBody(filled().replace(`## ${title}\n\nTexto.`, `## ${title}\n\n${empty}`));
      assert.deepEqual(errors.length, 1, `${title}: "${empty}"`);
      assert.ok(errors[0].includes(`"## ${title}" is empty`), errors[0]);
    }
  }
});

test("in the sections that accept Nada or nenhuma, the word must be written", () => {
  for (const title of ["Precisa da sua decisão", "Decisões de arquitetura", "Retorno sobre as instruções"]) {
    const empty = checkPrBody(
      filled().replace(`## ${title}\n\nTexto.`, `## ${title}\n\n<!-- "Nada" se não houver. -->`),
    );
    assert.equal(empty.length, 1, title);
    assert.match(empty[0], /write "Nada" or "nenhuma"/);
    for (const word of ["Nada", "Nada.", "nenhuma", "Nenhuma."]) {
      assert.deepEqual(checkPrBody(filled().replace(`## ${title}\n\nTexto.`, `## ${title}\n\n${word}`)), [], word);
    }
  }
});

test("the reviewer section may be empty, and the Closes right below it does not count as section text", () => {
  const body = filled().replace(
    "## Revisão independente\n\nTexto.",
    "## Revisão independente\n\n<!-- Preenchida pelo revisor. -->",
  );
  assert.deepEqual(checkPrBody(body), []);
  // With the last text section at the end, the Closes line does not fill it.
  const last = "## Retorno sobre as instruções";
  const moved = filled().replace(
    `${last}\n\nTexto.\n\n## Revisão independente\n\nTexto.`,
    `## Revisão independente\n\nTexto.\n\n${last}`,
  );
  const errors = checkPrBody(moved);
  assert.ok(
    errors.some((error) => error.includes(`"${last}" is empty`)),
    errors.join("; "),
  );
});

test("the template has every required section, in order", () => {
  const titles = [...template.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
  assert.deepEqual(titles, REQUIRED_SECTIONS);
});

test("each missing section is reported by name", () => {
  for (const title of REQUIRED_SECTIONS) {
    const body = filled().replace(`## ${title}\n`, "");
    assert.ok(
      checkPrBody(body).some((error) => error.includes(`"## ${title}"`)),
      title,
    );
  }
});

test("a section out of the template order fails", () => {
  const body = filled().replace("## Em uma frase\n\nTexto.\n\n", "").concat("\n## Em uma frase\n\nTexto.\n");
  assert.ok(checkPrBody(body).some((error) => error.includes("out of order")));
});

test("a title inside an HTML comment does not count as a section", () => {
  const body = filled().replace("## O que mudou\n\nTexto.", "<!--\n## O que mudou\n-->");
  assert.ok(checkPrBody(body).some((error) => error.includes('"## O que mudou"')));
});

test("a criteria table with only the header fails", () => {
  const errors = checkPrBody(filled({ criteria: "| Critério | Estado | Prova |\n| --- | --- | --- |" }));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /at least one row/);
});

test("a criterion row with an empty proof fails and quotes the criterion", () => {
  for (const proof of ["", " ", "-", "—", "–", "…", "...", "TODO", "``", "N/A", "n/a", "N/A.", "ok", "OK.", "`ok`"]) {
    const criteria = `| Critério | Estado | Prova |\n| --- | --- | --- |\n| Lista paginada | Verificado | ${proof} |`;
    const errors = checkPrBody(filled({ criteria }));
    assert.equal(errors.length, 1, `proof "${proof}"`);
    assert.match(errors[0], /Criterion without proof: "Lista paginada"/);
  }
});

test("a real proof passes, even when short or starting with ok", () => {
  for (const proof of ["`bun run test`", "à mão: abri a tela", "ok no teste `x.test.ts`", "#12"]) {
    const criteria = `| Critério | Estado | Prova |\n| --- | --- | --- |\n| Lista paginada | Verificado | ${proof} |`;
    assert.deepEqual(checkPrBody(filled({ criteria })), [], proof);
  }
});

test("a criterion row with an empty state column fails and quotes the criterion", () => {
  for (const state of ["", " ", "-", "``"]) {
    const criteria = `| Critério | Estado | Prova |\n| --- | --- | --- |\n| Lista paginada | ${state} | \`pnpm test\` |`;
    const errors = checkPrBody(filled({ criteria }));
    assert.equal(errors.length, 1, `state "${state}"`);
    assert.match(errors[0], /Criterion without a state: "Lista paginada"/);
  }
});

test("a criterion row without the third column fails", () => {
  const criteria = "| Critério | Estado | Prova |\n| --- | --- | --- |\n| Lista paginada | Verificado |";
  assert.equal(checkPrBody(filled({ criteria })).length, 1);
});

test("accepts Fixes and Resolves, and the statement that there is no issue", () => {
  assert.deepEqual(checkPrBody(filled({ closing: "Fixes #3" })), []);
  assert.deepEqual(checkPrBody(filled({ closing: "Closes #12." })), []);
  assert.deepEqual(checkPrBody(filled({ closing: "Resolves #3" })), []);
  assert.deepEqual(checkPrBody(filled({ closing: "Sem issue associada: pedido direto do fundador." })), []);
});

test("without Closes and without the statement, it fails; so does a statement without a reason", () => {
  assert.equal(checkPrBody(filled({ closing: "" })).length, 1);
  assert.equal(checkPrBody(filled({ closing: "Sem issue associada:" })).length, 1);
  assert.equal(checkPrBody(filled({ closing: "Closes #N" })).length, 1);
});

test("an empty or missing description reports every section", () => {
  assert.equal(checkPrBody("").length, REQUIRED_SECTIONS.length + 1);
  assert.equal(checkPrBody(null).length, REQUIRED_SECTIONS.length + 1);
});

test("Windows line endings do not get in the way", () => {
  assert.deepEqual(checkPrBody(filled().replace(/\n/g, "\r\n")), []);
});

test("exempts automations, and only them", () => {
  assert.match(exemptionFor({ number: 90, user: { login: "dependabot[bot]", type: "Bot" } }), /automation/);
  assert.match(exemptionFor({ number: 90, user: { login: "renovate[bot]", type: "User" } }), /automation/);
  assert.equal(exemptionFor({ number: 90, user: { login: "someone", type: "User" } }), undefined);
});

test("in CI, reads the description from the event and exits with 1 when it does not follow the template", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-pr-"));
  const run = (pullRequest) => {
    const eventPath = join(dir, "event.json");
    writeFileSync(eventPath, JSON.stringify({ pull_request: pullRequest }));
    return spawnSync(process.execPath, [script], { env: { ...process.env, GITHUB_EVENT_PATH: eventPath } });
  };
  const user = { login: "someone", type: "User" };
  assert.equal(run({ number: 90, user, body: filled() }).status, 0);
  assert.equal(run({ number: 90, user, body: null }).status, 1);
  assert.equal(run({ number: 90, user: { login: "dependabot[bot]", type: "Bot" }, body: null }).status, 0);
});

test("from the command line, reads the description from a file", () => {
  const file = join(mkdtempSync(join(tmpdir(), "check-pr-")), "body.md");
  writeFileSync(file, filled());
  const output = execFileSync(process.execPath, [script, file], { env: { ...process.env, GITHUB_EVENT_PATH: "" } });
  assert.match(output.toString(), /follows the template/);
});
