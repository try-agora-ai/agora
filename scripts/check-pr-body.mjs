// Checks that a pull request description follows the template in `.github/pull_request_template.md`.
// The rule and its exceptions are in `docs/README.md`, section "Formato do pull request".
//
// The section titles and the words the author types stay in Portuguese: they must match the template.
//
// Usage:
//   node scripts/check-pr-body.mjs <file-with-the-description>
//   node scripts/check-pr-body.mjs            # in CI: reads the event at GITHUB_EVENT_PATH
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Required sections, in the template order. */
export const REQUIRED_SECTIONS = [
  "Em uma frase",
  "Como ver funcionando",
  "O que mudou",
  "Critérios de aceite",
  "O que não foi feito",
  "Precisa da sua decisão",
  "Riscos e como desfazer",
  "Decisões de arquitetura",
  "Retorno sobre as instruções",
  "Revisão independente",
];

const CRITERIA_SECTION = "Critérios de aceite";
/** Filled in by the reviewer after the pull request is opened: it may be empty. */
const REVIEW_SECTION = "Revisão independente";
/** Sections where the template accepts "Nada" or "nenhuma" as the answer; the word must be written. */
const MAY_BE_NOTHING = ["Precisa da sua decisão", "Decisões de arquitetura", "Retorno sobre as instruções"];
/** A proof that proves nothing, already stripped of formatting and trailing punctuation. */
const EMPTY_PROOF = /^(-+|–+|—+|…|n\/a|na|ok|todo|tbd|\?+)?$/i;
const CLOSES_LINE = /^(closes|fixes|resolves) #\d+[.;,!]?\s*$/im;
const NO_ISSUE_LINE = /^sem issue associada: *\S.*$/im;
const HAS_TEXT = /[\p{L}\p{N}]/u;

const normalize = (text) => text.trim().toLowerCase();
const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
const isSeparator = (cells) => cells.every((cell) => /^:?-{3,}:?$/.test(cell));

/** Returns the list of problems in the description; an empty list means it follows the template. */
export function checkPrBody(rawBody) {
  // The template comments do not count as content.
  const body = (rawBody ?? "").replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
  const errors = [];

  const sections = [];
  for (const [index, line] of body.split("\n").entries()) {
    const heading = /^## +(.+?)\s*$/.exec(line);
    if (heading) sections.push({ title: normalize(heading[1]), line: index });
  }
  const lines = body.split("\n");
  const contentOf = (title) => {
    const at = sections.findIndex((section) => section.title === normalize(title));
    if (at === -1) return undefined;
    return lines.slice(sections[at].line + 1, sections[at + 1]?.line ?? lines.length);
  };

  let previous = -1;
  for (const title of REQUIRED_SECTIONS) {
    const at = sections.findIndex((section) => section.title === normalize(title));
    if (at === -1) {
      errors.push(`Missing section "## ${title}".`);
      continue;
    }
    if (at < previous) errors.push(`Section "## ${title}" is out of order. Follow the order of the template.`);
    previous = Math.max(previous, at);
  }

  for (const title of REQUIRED_SECTIONS) {
    if (title === CRITERIA_SECTION || title === REVIEW_SECTION) continue;
    const content = contentOf(title);
    if (!content) continue; // already reported as missing
    // The `Closes #N` line sits at the end of the description, inside the last section: it is not its text.
    const text = content.filter((line) => !CLOSES_LINE.test(line) && !NO_ISSUE_LINE.test(line)).join("\n");
    if (!HAS_TEXT.test(text)) {
      const hint = MAY_BE_NOTHING.includes(title) ? ' If there is nothing to say, write "Nada" or "nenhuma".' : "";
      errors.push(`Section "## ${title}" is empty.${hint}`);
    }
  }

  const criteria = contentOf(CRITERIA_SECTION);
  if (criteria) {
    const rows = criteria
      .filter((line) => line.trim().startsWith("|"))
      .map(cellsOf)
      .filter((cells) => !isSeparator(cells))
      .slice(1); // the first row is the header
    if (rows.length === 0) {
      errors.push(`The "${CRITERIA_SECTION}" table needs at least one row: Critério | Estado | Prova.`);
    }
    for (const cells of rows) {
      const clean = (cell) => (cell ?? "").replace(/[`*_]/g, "").trim();
      if (!HAS_TEXT.test(clean(cells[1]))) {
        errors.push(
          `Criterion without a state: "${cells[0] ?? ""}". Fill the second column: Verificado, Parcial or Não feito.`,
        );
      }
      const proof = clean(cells[2]).replace(/[.;,!]+$/, "");
      if (EMPTY_PROOF.test(proof)) {
        errors.push(
          `Criterion without proof: "${cells[0] ?? ""}". Fill the third column with the test or the command.`,
        );
      }
    }
  }

  if (!CLOSES_LINE.test(body) && !NO_ISSUE_LINE.test(body)) {
    errors.push('Missing "Closes #N". If there is no issue, write "Sem issue associada: <motivo>".');
  }
  return errors;
}

/** Says whether the pull request of the event is exempt from the format, and why. */
export function exemptionFor(pullRequest) {
  const login = pullRequest?.user?.login ?? "";
  if (pullRequest?.user?.type === "Bot" || login.endsWith("[bot]")) {
    return `opened by automation (${login})`;
  }
  return undefined;
}

function main(argv) {
  let body;
  if (argv[0]) {
    body = readFileSync(argv[0], "utf8");
  } else if (process.env.GITHUB_EVENT_PATH) {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    if (!event.pull_request) {
      console.log("check:pr: the event is not a pull request; nothing to check");
      return 0;
    }
    const exemption = exemptionFor(event.pull_request);
    if (exemption) {
      console.log(`check:pr: exempt, ${exemption}`);
      return 0;
    }
    body = event.pull_request.body ?? "";
  } else {
    console.error("Usage: node scripts/check-pr-body.mjs <file-with-the-description>");
    return 2;
  }

  const errors = checkPrBody(body);
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    console.error(
      "\nFix the description to follow .github/pull_request_template.md. Rule and exceptions: docs/README.md.",
    );
    return 1;
  }
  console.log("check:pr: the description follows the template");
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
