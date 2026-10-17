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
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { exemptionFor } from "./pr-context.mjs";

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
/** The states the template lists for a criterion, compared in lower case. */
const STATES = ["verificado", "parcial", "não feito"];
/** A proof that proves nothing, already stripped of formatting and trailing punctuation. */
const EMPTY_PROOF = /^(-+|–+|—+|…|n\/a|na|ok|todo|tbd|\?+)?$/i;
// GitHub also accepts a colon after the keyword and the issue written as `owner/repo#N`. Issue numbers start at 1.
const CLOSES_LINE = /^(closes|fixes|resolves):? +([\w.-]+\/[\w.-]+)?#[1-9]\d*[.;,!]?\s*$/im;
/** Any closing line, valid or not: it is never the text of the section it sits in. */
const CLOSING_LIKE = /^((closes|fixes|resolves):? +\S*#\d+|sem issue associada:)/i;
const NO_ISSUE_LINE = /^sem issue associada: *(.*)$/im;
const HAS_TEXT = /[\p{L}\p{N}]/u;
const HAS_LETTER = /\p{L}/u;
// A tag opens or closes a fold only inside raw HTML: escaped, in code or in a code span, it is text (GFM, 6.6).
const DETAILS_TAG = /<(\/?)details(?=[\s/>]|$)/gi;

const normalize = (text) => text.trim().toLowerCase();
const clean = (cell) => (cell ?? "").replace(/[`*_]/g, "").trim();
const lineOf = (text, index) => text.slice(0, index).split("\n").length;
const textOf = (node) => node.value ?? (node.children ?? []).map(textOf).join("");

/** Calls `visit` on every node of the tree, in the order of the source. */
function walk(node, visit) {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}

/**
 * The second-level titles and the tables of the description's structure, read by a GFM parser: outside code
 * and outside `<details>`. A title or a table there is shown as code or folded away, so it is not a section nor
 * the criteria table. Only top-level blocks count, as on the template: a title in a list or a quote is not one.
 */
function structuralBlocks(body) {
  const tree = fromMarkdown(body, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const headings = [];
  const tables = [];
  let details = 0;
  for (const block of tree.children) {
    if (details === 0 && block.type === "heading" && block.depth === 2) headings.push(block);
    if (details === 0 && block.type === "table") tables.push(block);
    walk(block, (node) => {
      if (node.type !== "html") return;
      for (const [, closing] of node.value.matchAll(DETAILS_TAG)) details = Math.max(0, details + (closing ? -1 : 1));
    });
  }
  return { headings, tables };
}

/** Returns the list of problems in the description; an empty list means it follows the template. */
export function checkPrBody(rawBody) {
  const errors = [];
  // The template comments do not count as content. They become blank lines, so line numbers stay those of the
  // description. A comment left open hides everything after it on GitHub, so it is reported and cut to the end.
  let body = (rawBody ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ""));
  const unclosed = body.indexOf("<!--");
  if (unclosed !== -1) {
    errors.push(
      `The HTML comment opened on line ${lineOf(body, unclosed)} is never closed, and GitHub hides everything after it. Close it with -->.`,
    );
    body = body.slice(0, unclosed);
  }

  const lines = body.split("\n");
  const { headings, tables } = structuralBlocks(body);
  // Line indexes from 0: `line` is where the title starts, `next` the first line after it (a setext title has two).
  const sections = headings.map((heading) => ({
    title: normalize(textOf(heading)),
    line: heading.position.start.line - 1,
    next: heading.position.end.line,
  }));
  const contentOf = (title) => {
    const at = sections.findIndex((section) => section.title === normalize(title));
    if (at === -1) return undefined;
    return { from: sections[at].next, to: sections[at + 1]?.line ?? lines.length };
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
    const count = sections.filter((section) => section.title === normalize(title)).length;
    if (count > 1) errors.push(`Section "## ${title}" appears ${count} times. Keep one.`);
  }

  for (const title of REQUIRED_SECTIONS) {
    if (title === CRITERIA_SECTION || title === REVIEW_SECTION) continue;
    const range = contentOf(title);
    if (!range) continue; // already reported as missing
    // The `Closes #N` line sits at the end of the description, inside the last section: it is not its text.
    const text = lines
      .slice(range.from, range.to)
      .filter((line) => !CLOSING_LIKE.test(line))
      .join("\n");
    if (!HAS_TEXT.test(text)) {
      const hint = MAY_BE_NOTHING.includes(title) ? ' If there is nothing to say, write "Nada" or "nenhuma".' : "";
      errors.push(`Section "## ${title}" is empty.${hint}`);
    }
  }

  const range = contentOf(CRITERIA_SECTION);
  if (range) {
    // Only the first table is the criteria table: the section may carry others below it, such as the local CI
    // results (pull request #197).
    const table = tables.find((block) => {
      const line = block.position.start.line - 1;
      return line >= range.from && line < range.to;
    });
    const rows = (table?.children ?? [])
      .slice(1) // the first row is the header
      .map((row) => row.children.map(textOf));
    if (rows.length === 0) {
      errors.push(`The "${CRITERIA_SECTION}" table needs at least one row: Critério | Estado | Prova.`);
    }
    for (const cells of rows) {
      if (!HAS_TEXT.test(clean(cells[0]))) {
        errors.push("A criteria row has no criterion. Copy it from the issue into the first column.");
      }
      const state = clean(cells[1]);
      if (!HAS_TEXT.test(state)) {
        errors.push(
          `Criterion without a state: "${cells[0] ?? ""}". Fill the second column: Verificado, Parcial or Não feito.`,
        );
      } else if (!STATES.includes(state.toLowerCase().replace(/\s+/g, " "))) {
        errors.push(`Criterion "${cells[0]}" has the state "${state}". Use Verificado, Parcial or Não feito.`);
      }
      const proof = clean(cells[2]).replace(/[.;,!]+$/, "");
      if (EMPTY_PROOF.test(proof)) {
        errors.push(
          `Criterion without proof: "${cells[0] ?? ""}". Fill the third column with the test or the command.`,
        );
      }
    }
  }

  if (!CLOSES_LINE.test(body)) {
    const noIssue = NO_ISSUE_LINE.exec(body);
    if (!noIssue) {
      errors.push(
        'Missing "Closes #N", with N the issue number. If there is no issue, write "Sem issue associada: <motivo>".',
      );
    } else if (!HAS_LETTER.test(noIssue[1])) {
      errors.push('"Sem issue associada:" needs the reason in words after it.');
    }
  }
  return errors;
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
