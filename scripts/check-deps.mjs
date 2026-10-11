// Confere as dependências declaradas em cada package.json contra as fronteiras da skill
// `arquitetura` ("Quem pode importar quem"). O Biome barra o import; isto barra a dependência.
import { readFileSync } from "node:fs";

const rules = {
  "packages/contracts": {
    dependencies: { only: [/^zod$/] },
  },
  "packages/domain": {
    dependencies: { never: [/^hono$/, /^@hono\//, /^@temporalio\//, /^@agora\/(api|web)$/] },
  },
  "apps/api": {
    dependencies: { never: [/^drizzle-orm$/, /^pg$/, /^@redis\//, /^redis$/, /^@agora\/web$/] },
  },
  "apps/web": {
    // O tipo do cliente da API é só tipo: fica em devDependencies.
    dependencies: { never: [/^@agora\/(domain|api)$/, /^drizzle-orm$/, /^pg$/, /^@redis\//] },
    devDependencies: { never: [/^@agora\/domain$/] },
  },
};

const errors = [];
for (const [dir, fields] of Object.entries(rules)) {
  const manifest = JSON.parse(readFileSync(new URL(`../${dir}/package.json`, import.meta.url), "utf8"));
  for (const [field, rule] of Object.entries(fields)) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      const forbidden = rule.never?.some((pattern) => pattern.test(name));
      const unlisted = rule.only && !rule.only.some((pattern) => pattern.test(name));
      if (forbidden || unlisted) errors.push(`${dir}/package.json: "${name}" não pode estar em ${field}`);
    }
  }
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  console.error('\nVeja .agents/skills/arquitetura/SKILL.md, seção "Quem pode importar quem".');
  process.exit(1);
}
console.log(`check:deps: ${Object.keys(rules).length} pacotes dentro das fronteiras`);
