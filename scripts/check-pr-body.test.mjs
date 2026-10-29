import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkPrBody, REQUIRED_SECTIONS } from "./check-pr-body.mjs";
import { exemptionFor } from "./pr-context.mjs";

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

// fails if: an unresolved diagnostic must falsely close its issue, or a reference fills an empty section
test("a diagnostic may reference its issue without closing it", () => {
  assert.deepEqual(checkPrBody(filled({ closing: "Refs #580" })), []);
  assert.equal(checkPrBody(filled({ closing: "Refs #0" })).length, 1);
  assert.equal(checkPrBody(filled({ closing: "Refs #N" })).length, 1);
  assert.equal(
    checkPrBody(filled({ closing: "Refs #580" }).replace("## Em uma frase\n\nTexto.", "## Em uma frase\n\nRefs #580"))
      .length,
    1,
  );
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

// fails if: any GitHub App account, such as a coding agent's, is exempt from the rule written for agents
test("a Bot account that is not dependabot or renovate follows the template", () => {
  for (const user of [
    { login: "coding-agent[bot]", type: "Bot" },
    { login: "github-actions[bot]", type: "Bot" },
    { login: "someone", type: "Bot" },
  ]) {
    assert.equal(exemptionFor({ number: 90, user }), undefined, user.login);
  }
});

const criteriaRow = (criterion, state) =>
  `| Critério | Estado | Prova |\n| --- | --- | --- |\n| ${criterion} | ${state} | \`bun run test\` |`;

// fails if: the state column takes any text instead of the three the template lists
test("a state other than Verificado, Parcial or Não feito fails and says which ones are accepted", () => {
  const errors = checkPrBody(filled({ criteria: criteriaRow("Lista paginada", "Banana") }));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /"Lista paginada" has the state "Banana"\. Use Verificado, Parcial or Não feito\./);
});

test("the three states pass in any case and with formatting", () => {
  for (const state of ["Verificado", "verificado", "**Parcial**", "Não feito", "NÃO FEITO"]) {
    assert.deepEqual(checkPrBody(filled({ criteria: criteriaRow("Lista paginada", state) })), [], state);
  }
});

// fails if: a row with an empty first column counts as a criterion
test("a row with an empty criterion fails and says what to fill", () => {
  for (const criterion of ["", " ", "``", "-"]) {
    const errors = checkPrBody(filled({ criteria: criteriaRow(criterion, "Verificado") }));
    assert.equal(errors.length, 1, `criterion "${criterion}"`);
    assert.match(errors[0], /A criteria row has no criterion\. Copy it from the issue into the first column\./);
  }
});

// fails if: an image in the proof column, which GitHub shows as a screenshot, counts as no proof
test("an image is a proof, with or without alternative text", () => {
  for (const proof of ["![resultado](https://example.com/result.png)", "![](https://example.com/result.png)"]) {
    const criteria = `| Critério | Estado | Prova |\n| --- | --- | --- |\n| A tela mostra o erro | Verificado | ${proof} |`;
    assert.deepEqual(checkPrBody(filled({ criteria })), [], proof);
  }
});

// fails if: a heading or a table inside a code block or a <details> counts as part of the description's structure
test("a title or a table inside a code block or a <details> does not count", () => {
  const fenced = filled({
    criteria: "```\n| Critério | Estado | Prova |\n| --- | --- | --- |\n| A | Verificado | x |\n```",
  });
  const fencedErrors = checkPrBody(fenced);
  assert.equal(fencedErrors.length, 1, fencedErrors.join("; "));
  assert.match(fencedErrors[0], /at least one row/);

  const folded = filled({
    criteria:
      "<details>\n<summary>Critérios</summary>\n\n| Critério | Estado | Prova |\n| --- | --- | --- |\n| A | Verificado | x |\n\n</details>",
  });
  assert.match(checkPrBody(folded).join("; "), /at least one row/);

  for (const [open, close] of [
    ["~~~md", "~~~"],
    ["<details><summary>Saída</summary>", "</details>"],
  ]) {
    const body = filled().replace("## O que mudou\n\nTexto.", `${open}\n## O que mudou\n\nTexto.\n${close}`);
    assert.ok(
      checkPrBody(body).some((error) => error.includes('Missing section "## O que mudou"')),
      open,
    );
  }
});

test("a code block or a <details> still counts as the text of its section", () => {
  const body = filled()
    .replace("## Como ver funcionando\n\nTexto.", "## Como ver funcionando\n\n```\nbun run dev\n```")
    .replace(
      "## O que mudou\n\nTexto.",
      "## O que mudou\n\n<details>\n<summary>Saída</summary>\n\n## Não é seção\n\n| a | b |\n\n</details>",
    );
  assert.deepEqual(checkPrBody(body), []);
});

// fails if: a tag written as inline code, which GitHub shows as text, folds the rest of the description away
test("a <details> or a fence written as inline code does not hide what follows", () => {
  const body = filled().replace(
    "## O que mudou\n\nTexto.",
    "## O que mudou\n\nTítulo em `<details>` não conta, nem dentro de ` ``` `.",
  );
  assert.deepEqual(checkPrBody(body), []);
});

// fails if: a table indented by four spaces, which GitHub shows as an indented code block, counts as the criteria
test("a table or a <details> inside an indented code block does not count", () => {
  const indented = filled({
    criteria: "    | Critério | Estado | Prova |\n    | --- | --- | --- |\n    | A | Verificado | x |",
  });
  const errors = checkPrBody(indented);
  assert.equal(errors.length, 1, errors.join("; "));
  assert.match(errors[0], /at least one row/);

  const body = filled().replace("## O que mudou\n\nTexto.", "## O que mudou\n\nTexto.\n\n    <details>");
  assert.deepEqual(checkPrBody(body), []);
});

// fails if: inline code delimited by three backticks at the start of a line opens a fence and hides what follows
test("inline code with three backticks at the start of a line does not open a code block", () => {
  const body = filled().replace("## O que mudou\n\nTexto.", "## O que mudou\n\n```bun run dev``` sobe tudo.");
  assert.deepEqual(checkPrBody(body), []);
});

// fails if: an escaped <details>, shown as text, folds the rest away, or a closing tag with a space is not seen
test("an escaped <details> folds nothing, and </details > with a space closes it", () => {
  const escaped = filled().replace("## O que mudou\n\nTexto.", "## O que mudou\n\nA tag \\<details> dobra a saída.");
  assert.deepEqual(checkPrBody(escaped), []);

  const spaced = filled().replace(
    "## O que mudou\n\nTexto.",
    "## O que mudou\n\n<details>\n<summary>Saída</summary>\n\nok\n\n</details >",
  );
  assert.deepEqual(checkPrBody(spaced), []);
});

// fails if: an escaped backslash before <details>, which GitHub shows as "\" and then a real tag, folds nothing (#201)
test("a <details> after an escaped backslash folds the rest of the description", () => {
  const body = filled().replace("## O que mudou\n\nTexto.", "## O que mudou\n\nA barra \\\\<details> dobra o resto.");
  assert.deepEqual(
    checkPrBody(body).filter((error) => error.startsWith("Missing section")),
    [
      'Missing section "## Critérios de aceite".',
      'Missing section "## O que não foi feito".',
      'Missing section "## Precisa da sua decisão".',
      'Missing section "## Riscos e como desfazer".',
      'Missing section "## Decisões de arquitetura".',
      'Missing section "## Retorno sobre as instruções".',
      'Missing section "## Revisão independente".',
    ],
  );
});

// fails if: an indented </details> inside the HTML block, which GitHub reads as HTML and closes, is read as code (#201)
test("an indented </details> inside the HTML block closes it", () => {
  const body = filled().replace(
    "## O que mudou\n\nTexto.",
    "## O que mudou\n\n<details>\n<summary>Saída</summary>\n    </details>",
  );
  assert.deepEqual(checkPrBody(body), []);
});

// fails if: a <details> opened inside <pre>, which GitHub closes with the </pre>, folds the rest of the description
test("a <details> inside a <pre> is closed with it", () => {
  const body = filled().replace("## O que mudou\n\nTexto.", "## O que mudou\n\n<pre>`<details>`</pre>");
  assert.deepEqual(checkPrBody(body), []);
});

// fails if: a <details> opened in a list item or a quote, which GitHub closes with the block, folds the rest away
test("a <details> inside a list item or a quote is closed with the block", () => {
  for (const block of ["- <details>", "> <details>"]) {
    const body = filled().replace("## O que mudou\n\nTexto.", `## O que mudou\n\n${block}`);
    assert.deepEqual(checkPrBody(body), [], block);
  }
});

// fails if: the end of an emphasis or of a <p>, which GitHub's HTML parser does not let close a <details>, unfolds it
test("a <details> inside an emphasis or a <p> still folds the rest of the description", () => {
  for (const inline of ["*a <details> b*", "<b><details></b>", "<p><details></p>"]) {
    const body = filled().replace("## O que mudou\n\nTexto.", `## O que mudou\n\n${inline}`);
    assert.ok(checkPrBody(body).includes('Missing section "## Revisão independente".'), inline);
  }
});

// fails if: a second "## Critérios de aceite" goes unnoticed and only the first one is read
test("a required section that appears twice fails", () => {
  const body = filled().replace("## O que não foi feito", "## Critérios de aceite\n\nMais.\n\n## O que não foi feito");
  const errors = checkPrBody(body);
  assert.equal(errors.length, 1, errors.join("; "));
  assert.match(errors[0], /Section "## Critérios de aceite" appears 2 times\. Keep one\./);
});

// fails if: a comment left open, which hides the rest of the description on GitHub, passes
test("an HTML comment that is never closed fails and gives its line", () => {
  const body = filled().replace("## O que mudou\n\nTexto.", "<!-- falta fechar\n\n## O que mudou\n\nTexto.");
  const errors = checkPrBody(body);
  assert.ok(
    errors.some((error) => /HTML comment opened on line 9 is never closed/.test(error) && /-->/.test(error)),
    errors.join("; "),
  );
});

// fails if: a second table in the criteria section, like the local CI results, is read as criteria (PR #197)
test("only the first table of the criteria section is the criteria table", () => {
  const criteria = [
    criteriaRow("Lista paginada", "Verificado"),
    "",
    "### CI local",
    "",
    "| Passo | Saída |",
    "| --- | --- |",
    "| `bun run verify` | 0 |",
  ].join("\n");
  assert.deepEqual(checkPrBody(filled({ criteria })), []);
});

// fails if: a closing line that GitHub accepts is refused, or an issue number that cannot exist passes
test("Closes accepts a colon and an issue in another repository's form, and refuses #0", () => {
  for (const closing of ["Closes: #12", "Closes try-agora-ai/agora#12", "fixes: try-agora-ai/agora#7."]) {
    assert.deepEqual(checkPrBody(filled({ closing })), [], closing);
  }
  for (const closing of ["Closes #0", "Closes #007", "Closes: #0"]) {
    assert.equal(checkPrBody(filled({ closing })).length, 1, closing);
  }
});

// fails if: "Sem issue associada:" followed by punctuation only counts as a reason
test("a no-issue statement needs a reason with letters", () => {
  for (const closing of ["Sem issue associada: .", "Sem issue associada: -", "Sem issue associada: 42"]) {
    assert.equal(checkPrBody(filled({ closing })).length, 1, closing);
  }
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
