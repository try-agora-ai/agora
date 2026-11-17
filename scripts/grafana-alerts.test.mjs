import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildGroups, RULES_FILE } from "./grafana-alerts.mjs";

// #1078: the production alerts. What the rules must hold, checked without Grafana.

const definition = JSON.parse(readFileSync(RULES_FILE, "utf8"));
const rules = definition.groups.flatMap((group) => group.rules);
const docs = readFileSync(new URL("../docs/alerts.md", import.meta.url), "utf8");
const options = { promUid: "prom", logsUid: "logs", runbookBase: "https://example.test/alerts.md" };
const seconds = (duration) => {
  const match = /^(\d+)([smh])$/.exec(duration);
  assert.ok(match, `duration ${duration}`);
  return Number(match[1]) * { s: 1, m: 60, h: 3600 }[match[2]];
};

test("each area the issue asks for has its rules", () => {
  assert.deepEqual(
    definition.groups.map((group) => group.name),
    ["runs", "http", "temporal", "memory", "core-credentials"],
  );
  assert.equal(new Set(rules.map((rule) => rule.uid)).size, rules.length);
});

test("every query is narrowed to the environment it was built for", () => {
  for (const env of ["production", "staging"]) {
    const other = env === "production" ? "staging" : "production";
    for (const rule of buildGroups(definition, { ...options, env }).flatMap((group) => group.rules)) {
      const query = rule.data[0].model.expr;
      assert.ok(query.includes(env), `${rule.uid}: ${query}`);
      assert.ok(!query.includes(other), `${rule.uid}: ${query}`);
      assert.ok(!query.includes("__ENV"), `${rule.uid}: placeholder left in ${query}`);
      assert.equal(rule.labels.agora_env, env);
    }
  }
});

test("staging and production never share a rule group, which a PUT replaces whole", () => {
  const titles = (env) => buildGroups(definition, { ...options, env }).map((group) => group.title);
  const production = titles("production");
  for (const title of titles("staging")) assert.ok(!production.includes(title), title);
  for (const group of buildGroups(definition, { ...options, env: "staging" }))
    for (const rule of group.rules) assert.equal(rule.ruleGroup, group.title);
});

test("no alert carries a template, so none can print what a label or log line holds (ADR-0014)", () => {
  for (const rule of buildGroups(definition, { ...options, env: "production" }).flatMap((group) => group.rules)) {
    const shown = JSON.stringify([rule.title, rule.labels, rule.annotations]);
    assert.ok(!shown.includes("{{"), `${rule.uid}: ${shown}`);
    assert.ok(!shown.includes("$labels") && !shown.includes("$values"), `${rule.uid}: ${shown}`);
  }
});

test("a repeat of model_refused, every Run failing, fires within 15 minutes", () => {
  const rule = rules.find((candidate) => candidate.uid === "agora-runs-failing");
  assert.match(rule.expr, /agora_run_status="failed"/);
  const metricExport = 60;
  const evaluation = 60;
  assert.ok(rule.rangeSeconds + seconds(rule.for) + metricExport + evaluation <= 15 * 60);
});

test("docs/alerts.md describes every rule with its threshold", () => {
  for (const rule of rules) {
    // The heading is the uid alone, so the runbook link of the alert (`#<uid>`) lands on it.
    const section = docs.split(/^### /m).find((part) => part.startsWith(`${rule.uid}\n`));
    assert.ok(section, `docs/alerts.md has no section for ${rule.uid}`);
    assert.ok(
      section.includes(`Limite: ${rule.threshold.type === "gt" ? ">" : "<"} ${rule.threshold.value}`),
      `${rule.uid}: threshold`,
    );
  }
});
