import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { nodeVersionProblem } from "./check-node.mjs";

test("a versão do .nvmrc passa, em qualquer minor e com ou sem o v", () => {
  assert.equal(nodeVersionProblem("24\n", "24.18.0"), undefined);
  assert.equal(nodeVersionProblem("v24.3.0", "v24.0.0"), undefined);
});

test("outra versão do Node devolve a mensagem com a esperada e a em uso", () => {
  for (const current of ["18.19.1", "22.22.2", "26.0.0"]) {
    const problem = nodeVersionProblem("24\n", current);
    assert.match(problem, /Node\.js 24/);
    assert.ok(problem.includes(current), problem);
  }
});

test(".nvmrc sem número é apontado, em vez de passar calado", () => {
  assert.match(nodeVersionProblem("lts/*", "24.18.0"), /\.nvmrc não traz/);
});

test("pnpm verify e pnpm dev conferem a versão do Node antes de tudo", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(scripts.verify, /^pnpm check:node && /);
  assert.match(scripts.dev, /^pnpm check:node && /);
  assert.equal(scripts["check:node"], "node scripts/check-node.mjs");
});
