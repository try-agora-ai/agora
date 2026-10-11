// Procura, nos textos e no código do repositório, os sinônimos que `docs/GLOSSARY.md` manda não usar.
// Só entram na busca os sinônimos escritos entre crases na última coluna da tabela do glossário
// ("conferido por máquina"); os sem crases são só orientação para quem revisa.
//
// Com `--strict`, sai com 1 quando acha algum: é assim que o script `check:glossary` do package.json
// o chama, e por isso um sinônimo proibido falha o `pnpm verify` e o CI. Sem a opção, só avisa.
//
// Escape, para ser raro: um comentário `glossary-ignore: <motivo>` na mesma linha. Sem motivo, não vale.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const GLOSSARY = "docs/GLOSSARY.md";
const SYNONYMS_COLUMN = "sinônimos a não usar";

/** Arquivos conferidos: documentação, skills, modelo de arquitetura e código-fonte nosso. */
const INCLUDED = [
  /^AGENTS\.md$/,
  /^README\.md$/,
  /^\.agents\/.+\.md$/,
  /^\.github\/.+\.md$/,
  /^docs\/.+\.md$/,
  /^architecture\/.+\.(c4|md)$/,
  /^(apps|packages|rust)\/.+\.(md|ts|tsx|rs)$/,
];
const EXCLUDED = [/^docs\/GLOSSARY\.md$/, /^apps\/web\/src\/components\/ui\//, /\/migrations\/meta\//];

const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());

/** Lê a tabela de termos e devolve `{ term, forbidden }` para cada linha com sinônimo entre crases. */
export function parseGlossary(markdown) {
  const entries = [];
  let column = -1;
  for (const line of markdown.split("\n")) {
    if (!line.trim().startsWith("|")) {
      column = -1; // a tabela acabou
      continue;
    }
    const cells = cellsOf(line);
    if (column === -1) {
      column = cells.findIndex((cell) => cell.toLowerCase() === SYNONYMS_COLUMN);
      if (column === -1) column = -2; // tabela sem a coluna: ignora até acabar
      continue;
    }
    if (column < 0 || cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
    const forbidden = [...(cells[column] ?? "").matchAll(/`([^`]+)`/g)].map((match) => match[1]);
    if (forbidden.length > 0) entries.push({ term: cells[0].replace(/[`*]/g, ""), forbidden });
  }
  return entries;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Limite de palavra: o sinônimo não conta dentro de outra palavra (`salada`), de identificador
// (`sala_id`, `salaId`) nem de composto com hífen (`multi-tenant`, `feat/12-inbox`).
const BEFORE = "(?<![\\p{L}\\p{N}_]|[\\p{L}\\p{N}]-)";
const AFTER = "(?![\\p{L}\\p{N}_]|-[\\p{L}\\p{N}])";

const IGNORE = /glossary-ignore(?::(.*))?/i;
const COMMENT_END = /(-->|\*\/\}?)\s*$/;

/** Motivo do `glossary-ignore` da linha: `undefined` se não há o comentário, `""` se veio sem motivo. */
export function ignoreReason(line) {
  const match = IGNORE.exec(line);
  if (!match) return undefined;
  const reason = (match[1] ?? "").replace(COMMENT_END, "").trim();
  return /\p{L}{3,}/u.test(reason) ? reason : "";
}

/**
 * Acha os sinônimos proibidos num texto, por palavra inteira e sem diferenciar maiúsculas.
 * Linha com `glossary-ignore: <motivo>` é pulada; sem motivo, a ocorrência volta com `missingReason`.
 */
export function findForbidden(text, entries) {
  const hits = [];
  const patterns = entries.flatMap(({ term, forbidden }) =>
    forbidden.map((word) => ({
      term,
      word,
      pattern: new RegExp(`${BEFORE}${escapeRegExp(word)}${AFTER}`, "iu"),
    })),
  );
  for (const [index, line] of text.split("\n").entries()) {
    const reason = ignoreReason(line);
    if (reason) continue;
    for (const { term, word, pattern } of patterns) {
      if (!pattern.test(line)) continue;
      hits.push({ line: index + 1, word, term, ...(reason === "" ? { missingReason: true } : {}) });
    }
  }
  return hits;
}

function main(argv) {
  const strict = argv.includes("--strict");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const entries = parseGlossary(readFileSync(new URL(`../${GLOSSARY}`, import.meta.url), "utf8"));
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((file) => INCLUDED.some((rule) => rule.test(file)) && !EXCLUDED.some((rule) => rule.test(file)));

  let count = 0;
  for (const file of files) {
    let text;
    try {
      text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    } catch {
      continue; // listado pelo git, mas apagado na árvore de trabalho
    }
    for (const hit of findForbidden(text, entries)) {
      count += 1;
      const ignored = hit.missingReason
        ? " (glossary-ignore sem motivo não vale: escreva `glossary-ignore: <motivo>`)"
        : "";
      const message = `"${hit.word}": o glossário pede "${hit.term}"${ignored}`;
      if (process.env.GITHUB_ACTIONS && !strict) {
        console.log(`::warning file=${file},line=${hit.line},title=Glossário::${message}`);
      } else {
        console.log(`${file}:${hit.line}: ${message}`);
      }
    }
  }

  const words = entries.reduce((total, entry) => total + entry.forbidden.length, 0);
  console.log(`check:glossary: ${count} ocorrência(s) de ${words} sinônimo(s) proibido(s) em ${files.length} arquivos`);
  if (count > 0) {
    console.log(`check:glossary: ${strict ? "troque pelo termo do glossário" : "modo de aviso"}. Veja ${GLOSSARY}.`);
  }
  return count > 0 && strict ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
