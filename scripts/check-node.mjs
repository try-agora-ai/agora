// Confere se o Node em uso é o da versão fixada em `.nvmrc`. Roda antes do `pnpm verify` e do
// `pnpm dev`, porque o `pnpm install` não recusa outra versão (ADR-0001).
//
// Este arquivo precisa rodar em versões antigas do Node: sem sintaxe nem API recente.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Devolve a mensagem de erro, ou `undefined` quando a versão em uso é a esperada. */
export function nodeVersionProblem(nvmrc, current) {
  const expected = String(nvmrc).trim().replace(/^v/, "").split(".")[0];
  const major = String(current).replace(/^v/, "").split(".")[0];
  if (!/^\d+$/.test(expected)) return `.nvmrc não traz uma versão do Node: "${String(nvmrc).trim()}"`;
  if (major === expected) return undefined;
  return `Este repositório usa Node.js ${expected} (veja .nvmrc); o Node em uso é ${current}. Troque a versão (por exemplo, \`nvm use\`) e rode de novo.`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problem = nodeVersionProblem(
    readFileSync(new URL("../.nvmrc", import.meta.url), "utf8"),
    process.versions.node,
  );
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
}
