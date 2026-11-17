#!/usr/bin/env node
// #1078: turns infra/grafana/alert-rules.json into the bodies of Grafana's provisioning API, one rule group per file,
// for one environment. docs/alerts.md says how to apply them and how to rehearse each alert.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

export const RULES_FILE = new URL("../infra/grafana/alert-rules.json", import.meta.url);

/** Every series of our services is joined to its resource, which carries the environment (ADR-0033). */
const envJoin = (env) => `* on (job, instance) group_left () target_info{deployment_environment_name="${env}"}`;
const envLogLabel = (env) => `deployment_environment_name="${env}"`;

/** The query of a rule, with the environment put in its placeholders. */
export function queryFor(expr, env) {
  return expr
    .replaceAll("__ENV_JOIN__", envJoin(env))
    .replaceAll("__ENV_LOG_LABEL__", envLogLabel(env))
    .replaceAll("__ENV__", env);
}

/**
 * The rule groups of `env`, as `PUT /api/v1/provisioning/folder/{folder}/rule-groups/{group}` takes them. Titles,
 * labels and annotations are fixed text: no template, so no alert can carry what a label or a log line holds
 * (ADR-0014).
 */
export function buildGroups(definition, { env, promUid, logsUid, runbookBase }) {
  // The environment is in the group's name: a PUT replaces the whole group, so staging and production must never share
  // one, or the rehearsal would replace the production rules.
  return definition.groups.map((group) => ({
    title: `${group.name}-${env}`,
    folderUid: definition.folder.uid,
    interval: 60,
    rules: group.rules.map((rule) => ({
      uid: `${rule.uid}-${env}`,
      title: `${rule.title} (${env})`,
      folderUID: definition.folder.uid,
      ruleGroup: `${group.name}-${env}`,
      condition: "C",
      data: [
        {
          refId: "A",
          relativeTimeRange: { from: rule.rangeSeconds, to: 0 },
          datasourceUid: rule.datasource === "logs" ? logsUid : promUid,
          model: {
            refId: "A",
            expr: queryFor(rule.expr, env),
            ...(rule.datasource === "logs" ? { queryType: "instant" } : { instant: true }),
          },
        },
        {
          refId: "C",
          relativeTimeRange: { from: 0, to: 0 },
          datasourceUid: "__expr__",
          model: {
            refId: "C",
            type: "threshold",
            expression: "A",
            conditions: [{ evaluator: { type: rule.threshold.type, params: [rule.threshold.value] } }],
          },
        },
      ],
      noDataState: rule.noData,
      execErrState: "Error",
      for: rule.for,
      labels: { agora_env: env, agora_alert: rule.uid },
      annotations: { summary: rule.summary, runbook_url: `${runbookBase}#${rule.uid}` },
      isPaused: false,
    })),
  }));
}

function main() {
  const { values } = parseArgs({
    options: {
      env: { type: "string" },
      "prom-uid": { type: "string", default: "grafanacloud-prom" },
      "logs-uid": { type: "string", default: "grafanacloud-logs" },
      out: { type: "string" },
    },
  });
  if (!values.env || !values.out) {
    console.error(
      "usage: node scripts/grafana-alerts.mjs --env <production|staging> --out <dir> [--prom-uid <uid>] [--logs-uid <uid>]",
    );
    process.exit(2);
  }
  const definition = JSON.parse(readFileSync(RULES_FILE, "utf8"));
  const groups = buildGroups(definition, {
    env: values.env,
    promUid: values["prom-uid"],
    logsUid: values["logs-uid"],
    runbookBase: "https://github.com/try-agora-ai/agora/blob/development/docs/alerts.md",
  });
  mkdirSync(values.out, { recursive: true });
  for (const group of groups) {
    const file = join(values.out, `${group.title}.json`);
    writeFileSync(file, `${JSON.stringify(group, null, 2)}\n`);
    console.log(
      `gcx api /api/v1/provisioning/folder/${group.folderUid}/rule-groups/${group.title} -X PUT -H "X-Disable-Provenance: true" -d @${file}`,
    );
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
