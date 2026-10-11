// Confere se a descrição de um pull request segue o modelo de `.github/pull_request_template.md`.
// A regra e as exceções estão em `docs/README.md`, seção "Formato do pull request".
//
// Uso:
//   node scripts/check-pr-body.mjs <arquivo-com-a-descrição>
//   node scripts/check-pr-body.mjs            # no CI: lê o evento em GITHUB_EVENT_PATH
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Seções obrigatórias, na ordem do modelo. */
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
/** Preenchida pelo revisor depois que o pull request é aberto: pode estar vazia. */
const REVIEW_SECTION = "Revisão independente";
/** Seções em que o modelo aceita "Nada" ou "nenhuma" como resposta; a palavra precisa estar escrita. */
const MAY_BE_NOTHING = ["Precisa da sua decisão", "Decisões de arquitetura", "Retorno sobre as instruções"];
/** Prova que não prova nada, já sem a formatação e sem a pontuação do fim. */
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

/** Devolve a lista de problemas da descrição; lista vazia significa que ela segue o modelo. */
export function checkPrBody(rawBody) {
  // Os comentários do modelo não contam como conteúdo.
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
      errors.push(`Falta a seção "## ${title}".`);
      continue;
    }
    if (at < previous) errors.push(`A seção "## ${title}" está fora da ordem do modelo.`);
    previous = Math.max(previous, at);
  }

  for (const title of REQUIRED_SECTIONS) {
    if (title === CRITERIA_SECTION || title === REVIEW_SECTION) continue;
    const content = contentOf(title);
    if (!content) continue; // já apontada como faltando
    // A linha `Closes #N` fica no fim da descrição, dentro da última seção: não conta como texto dela.
    const text = content.filter((line) => !CLOSES_LINE.test(line) && !NO_ISSUE_LINE.test(line)).join("\n");
    if (!HAS_TEXT.test(text)) {
      const hint = MAY_BE_NOTHING.includes(title) ? ' Se não houver o que dizer, escreva "Nada" ou "nenhuma".' : "";
      errors.push(`A seção "## ${title}" está vazia.${hint}`);
    }
  }

  const criteria = contentOf(CRITERIA_SECTION);
  if (criteria) {
    const rows = criteria
      .filter((line) => line.trim().startsWith("|"))
      .map(cellsOf)
      .filter((cells) => !isSeparator(cells))
      .slice(1); // a primeira linha é o cabeçalho
    if (rows.length === 0) {
      errors.push(`A tabela de "${CRITERIA_SECTION}" precisa de ao menos uma linha: critério | estado | prova.`);
    }
    for (const cells of rows) {
      const clean = (cell) => (cell ?? "").replace(/[`*_]/g, "").trim();
      if (!HAS_TEXT.test(clean(cells[1]))) {
        errors.push(
          `Critério sem estado: "${cells[0] ?? ""}". Preencha a segunda coluna: Verificado, Parcial ou Não feito.`,
        );
      }
      const proof = clean(cells[2]).replace(/[.;,!]+$/, "");
      if (EMPTY_PROOF.test(proof)) {
        errors.push(`Critério sem prova: "${cells[0] ?? ""}". Preencha a terceira coluna com o teste ou o comando.`);
      }
    }
  }

  if (!CLOSES_LINE.test(body) && !NO_ISSUE_LINE.test(body)) {
    errors.push('Falta "Closes #N". Se não houver issue, escreva "Sem issue associada: <motivo>".');
  }
  return errors;
}

/** Diz se o pull request do evento está dispensado do formato, e por quê. */
export function exemptionFor(pullRequest) {
  const login = pullRequest?.user?.login ?? "";
  if (pullRequest?.user?.type === "Bot" || login.endsWith("[bot]")) {
    return `aberto por automação (${login})`;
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
      console.log("check:pr: o evento não é de pull request; nada a conferir");
      return 0;
    }
    const exemption = exemptionFor(event.pull_request);
    if (exemption) {
      console.log(`check:pr: dispensado, ${exemption}`);
      return 0;
    }
    body = event.pull_request.body ?? "";
  } else {
    console.error("Uso: node scripts/check-pr-body.mjs <arquivo-com-a-descrição>");
    return 2;
  }

  const errors = checkPrBody(body);
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    console.error("\nA descrição segue .github/pull_request_template.md. Regra e exceções: docs/README.md.");
    return 1;
  }
  console.log("check:pr: a descrição segue o modelo");
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
