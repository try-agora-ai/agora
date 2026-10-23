import type { ProofResult } from "./run.ts";
import type { Secrets } from "./secrets.ts";
import { isSafeEntry, isSafePath, isSafeRoute, namesOf } from "./shape.ts";

// #260: the proof's report, in Markdown, to post on the issue as a comment: the checks and the differences between the
// real services' answers and the fakes', by route and path. Nothing a provider wrote reaches it. The comparison is told
// by routes and `path: type` entries of the safe forms (`isSafeRoute`, `isSafeEntry`), and a path only by the names of
// fields the fakes answer (`ProofResult.sources[].known`): a field only the real service answers is told as a count at
// the last path the fakes know, without its name, which is the service's text and may be anything (a secret it echoes
// as a key among them). Behind that list, each path is cleaned of the run's secrets as a name, and never a type: the
// cleaning of free text takes a field named like a credential, and its type, for a credential and its value. What is
// free text (the names of the checks and their problems) is cleaned of the run's secrets, piece by piece.

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");
const code = (text: string) => `\`${text}\``;
const route = (text: string) => code(isSafeRoute(text) ? text : "a route out of the safe form");
const OUT_OF_FORM = "an entry out of the safe form";

/**
 * The entries of one side of a route as the report tells them: each one whose names the fakes all answer, as it is,
 * and the fields they never answered as a count at the path before the first of them.
 */
function entries(all: string[], known: ReadonlySet<string>, secrets: Secrets): string {
  const told = new Set<string>();
  const unknown = new Map<string, Set<string>>();
  for (const entry of all) {
    const at = entry.lastIndexOf(": ");
    if (at === -1) {
      told.add(OUT_OF_FORM);
      continue;
    }
    const path = entry.slice(0, at);
    const names = namesOf(path);
    const first = names.findIndex((name) => name !== "" && name !== "$" && name !== "*" && !known.has(name));
    if (first === -1) {
      const cleaned = `${secrets.clean(path)}${entry.slice(at)}`;
      told.add(isSafeEntry(cleaned) ? cleaned : OUT_OF_FORM);
    } else {
      const parent = first === 0 ? "$" : path.split(".").slice(0, first).join(".");
      unknown.set(parent, (unknown.get(parent) ?? new Set()).add(names[first] ?? ""));
    }
  }
  const counts = [...unknown]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([parent, fields]) => {
      const cleaned = secrets.clean(parent);
      const where = code(isSafePath(cleaned) ? cleaned : "a path out of the safe form");
      return `${fields.size} ${fields.size === 1 ? "field" : "fields"} only the real service has, at ${where}`;
    });
  const lines = [...[...told].sort().map(code), ...counts];
  return lines.length === 0 ? "—" : lines.join("<br>");
}

/** The report's Markdown, already safe to write as it is (`emit`): nothing in it is cleaned again. */
export class Report {
  readonly markdown: string;

  constructor(markdown: string) {
    this.markdown = markdown;
  }
}

export function renderReport(result: ProofResult, options: { date: string; secrets: Secrets }): Report {
  const { secrets } = options;
  const free = (text: string) => secrets.clean(text);
  const lines = [
    `## Proof of the connectors against the real Notion and Google Drive, ${options.date}`,
    "",
    `**Result: ${result.ok ? "passed" : "failed"}.** The same steps ran on the real services and on the fakes; each check is the real side's, and "on the fakes" marks one that failed on the fakes. A difference is a path or a type of an answer the real service gave and the fakes never did.`,
  ];
  for (const source of result.sources) {
    lines.push("", `### ${cell(free(source.name))}`, "", "| Step | Check | Result |", "| --- | --- | --- |");
    for (const check of source.checks) {
      lines.push(
        `| ${check.step} | ${cell(free(check.name))} | ${check.ok ? "ok" : `**failed**: ${cell(free(check.problem ?? ""))}`} |`,
      );
    }
    const { comparison } = source;
    const known = new Set(source.known);
    const differences = comparison.routes.filter((each) => each.onlyReal.length > 0).length;
    lines.push(
      "",
      `Answers compared with the fakes: ${differences} route(s) with a difference, ${comparison.onlyReal.length} route(s) the fakes never answered.`,
    );
    if (comparison.routes.length > 0) {
      lines.push("", "| Route | Only the real service | Only the fakes |", "| --- | --- | --- |");
      for (const each of comparison.routes) {
        lines.push(
          `| ${route(each.route)} | ${entries(each.onlyReal, known, secrets)} | ${entries(each.onlyRecorded, known, secrets)} |`,
        );
      }
    }
    if (comparison.onlyReal.length > 0) {
      lines.push(
        "",
        "Routes only the real service answered:",
        "",
        ...comparison.onlyReal.map((each) => `- ${route(each)}`),
      );
    }
    if (comparison.onlyRecorded.length > 0) {
      lines.push(
        "",
        "Routes only the fakes answered (not a failure):",
        "",
        ...comparison.onlyRecorded.map((each) => `- ${route(each)}`),
      );
    }
  }
  return new Report(`${lines.join("\n")}\n`);
}
