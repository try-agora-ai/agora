import type { ProofResult } from "./run.ts";
import type { Secrets } from "./secrets.ts";
import { isSafeEntry, isSafeRoute } from "./shape.ts";

// #260: the proof's report, in Markdown, to post on the issue as a comment: the checks and the differences between the
// real services' answers and the fakes', by route and path. The comparison is told only by routes and `path: type`
// entries of the safe forms (`isSafeRoute`, `isSafeEntry`): plain names of fields and types of a closed vocabulary,
// with no value to clean. The cleaning of free text takes a field named like a credential, and its type, for a
// credential and its value, so it never touches them. What is free text (the names of the checks and their problems)
// is cleaned of the run's secrets, piece by piece.

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");
const code = (text: string) => `\`${text}\``;
const route = (text: string) => code(isSafeRoute(text) ? text : "a route out of the safe form");
const list = (entries: string[]) => {
  const safe = new Set(entries.map((entry) => (isSafeEntry(entry) ? entry : "an entry out of the safe form")));
  return safe.size === 0 ? "—" : [...safe].sort().map(code).join("<br>");
};

/** The report's Markdown, already safe to write as it is (`emit`): nothing in it is cleaned again. */
export class Report {
  readonly markdown: string;

  constructor(markdown: string) {
    this.markdown = markdown;
  }
}

export function renderReport(result: ProofResult, options: { date: string; secrets: Secrets }): Report {
  const free = (text: string) => options.secrets.clean(text);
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
    const differences = comparison.routes.filter((each) => each.onlyReal.length > 0).length;
    lines.push(
      "",
      `Answers compared with the fakes: ${differences} route(s) with a difference, ${comparison.onlyReal.length} route(s) the fakes never answered.`,
    );
    if (comparison.routes.length > 0) {
      lines.push("", "| Route | Only the real service | Only the fakes |", "| --- | --- | --- |");
      for (const each of comparison.routes) {
        lines.push(`| ${route(each.route)} | ${list(each.onlyReal)} | ${list(each.onlyRecorded)} |`);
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
