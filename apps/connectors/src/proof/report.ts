import type { ProofResult } from "./run.ts";

// #260: the proof's report, in Markdown, to post on the issue as a comment: the checks and the differences between the
// real services' answers and the fakes', by route and path. It holds only what the proof's own code wrote (the names of
// checks, routes, paths and types, and the problems told without values), never a token, an id or content.

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");
const code = (text: string) => `\`${text.replaceAll("`", "'")}\``;
const list = (entries: string[]) => (entries.length === 0 ? "—" : entries.map(code).join("<br>"));

export function renderReport(result: ProofResult, options: { date: string }): string {
  const lines = [
    `## Proof of the connectors against the real Notion and Google Drive, ${options.date}`,
    "",
    `**Result: ${result.ok ? "passed" : "failed"}.** The same steps ran on the real services and on the fakes; each check is the real side's, and "on the fakes" marks one that failed on the fakes. A difference is a path or a type of an answer the real service gave and the fakes never did.`,
  ];
  for (const source of result.sources) {
    lines.push("", `### ${source.name}`, "", "| Step | Check | Result |", "| --- | --- | --- |");
    for (const check of source.checks) {
      lines.push(
        `| ${check.step} | ${cell(check.name)} | ${check.ok ? "ok" : `**failed**: ${cell(check.problem ?? "")}`} |`,
      );
    }
    const { comparison } = source;
    const differences = comparison.routes.filter((route) => route.onlyReal.length > 0).length;
    lines.push(
      "",
      `Answers compared with the fakes: ${differences} route(s) with a difference, ${comparison.onlyReal.length} route(s) the fakes never answered.`,
    );
    if (comparison.routes.length > 0) {
      lines.push("", "| Route | Only the real service | Only the fakes |", "| --- | --- | --- |");
      for (const route of comparison.routes) {
        lines.push(`| ${code(route.route)} | ${list(route.onlyReal)} | ${list(route.onlyRecorded)} |`);
      }
    }
    if (comparison.onlyReal.length > 0) {
      lines.push(
        "",
        "Routes only the real service answered:",
        "",
        ...comparison.onlyReal.map((route) => `- ${code(route)}`),
      );
    }
    if (comparison.onlyRecorded.length > 0) {
      lines.push(
        "",
        "Routes only the fakes answered (not a failure):",
        "",
        ...comparison.onlyRecorded.map((route) => `- ${code(route)}`),
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
