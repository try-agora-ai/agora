// Weekly report of remote branches that look abandoned (ADR-0016): no open pull request and no commit for
// more than 14 days. It opens, or updates, ONE issue with the list. It deletes nothing, and when there is
// nothing to report it does nothing.
//
// The issue is written in Portuguese, like every issue of the repository.
//
// Usage:
//   node scripts/report-stale-branches.mjs [--dry-run]
//   Needs GITHUB_TOKEN and GITHUB_REPOSITORY (`owner/name`), as GitHub Actions provides them.
import { fileURLToPath } from "node:url";
import { FIXED_BRANCHES } from "./pr-context.mjs";

export const MAX_AGE_DAYS = 14;
export const ISSUE_TITLE = "Limpeza: branches sem pull request e sem commit há mais de 14 dias";
export const ISSUE_LABEL = "housekeeping";
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @param {{ name: string, committedAt: string, openPullRequests: number }[]} branches
 * @param {Date} now
 * @returns {{ name: string, committedAt: string, days: number }[]} oldest first
 */
export function findStaleBranches(branches, now) {
  return branches
    .filter(({ name, openPullRequests }) => !FIXED_BRANCHES.includes(name) && openPullRequests === 0)
    .map(({ name, committedAt }) => ({
      name,
      committedAt,
      days: Math.floor((now.getTime() - new Date(committedAt).getTime()) / DAY_MS),
    }))
    .filter(({ days }) => days > MAX_AGE_DAYS)
    .sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));
}

/** The issue body. Branch names go inside backticks: they are data, not Markdown. */
export function renderReport(stale, now) {
  const rows = stale.map(
    ({ name, committedAt, days }) => `| \`${name.replaceAll("`", "")}\` | ${committedAt.slice(0, 10)} | ${days} |`,
  );
  return [
    `Relatório de ${now.toISOString().slice(0, 10)}, gerado pelo workflow "Stale branches report". Ele só relata: nenhuma branch foi apagada.`,
    "",
    `Estas branches não têm pull request aberto nem commit há mais de ${MAX_AGE_DAYS} dias:`,
    "",
    "| Branch | Último commit | Dias parada |",
    "| --- | --- | --- |",
    ...rows,
    "",
    "Para cada uma, decida: abrir o pull request para `development`, ou apagar (`git push origin --delete <branch>`). " +
      "Esta issue é atualizada toda semana enquanto houver branch na lista; feche quando a lista estiver resolvida.",
    "",
  ].join("\n");
}

async function github(path, { method = "GET", body } = {}) {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      "x-github-api-version": "2022-11-28",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok || payload.errors) {
    throw new Error(
      `GitHub ${method} ${path} failed (${response.status}): ${JSON.stringify(payload.errors ?? payload)}`,
    );
  }
  return payload;
}

const BRANCHES_QUERY = `
  query ($owner: String!, $name: String!, $after: String) {
    repository(owner: $owner, name: $name) {
      refs(refPrefix: "refs/heads/", first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          name
          target { ... on Commit { committedDate } }
          associatedPullRequests(states: OPEN) { totalCount }
        }
      }
    }
  }`;

async function listBranches(owner, name) {
  const branches = [];
  let after = null;
  do {
    const { data } = await github("/graphql", {
      method: "POST",
      body: { query: BRANCHES_QUERY, variables: { owner, name, after } },
    });
    const { nodes, pageInfo } = data.repository.refs;
    for (const node of nodes) {
      branches.push({
        name: node.name,
        committedAt: node.target.committedDate,
        openPullRequests: node.associatedPullRequests.totalCount,
      });
    }
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (after);
  return branches;
}

async function main(argv) {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const [owner, name] = repository.split("/");
  if (!process.env.GITHUB_TOKEN || !owner || !name) {
    console.error("Set GITHUB_TOKEN and GITHUB_REPOSITORY (owner/name) to list the branches of the repository.");
    return 2;
  }
  const now = new Date();
  const stale = findStaleBranches(await listBranches(owner, name), now);
  if (stale.length === 0) {
    console.log("branches:report: no stale branch; nothing to report");
    return 0;
  }
  const body = renderReport(stale, now);
  if (argv.includes("--dry-run")) {
    console.log(`branches:report: ${stale.length} stale branch(es); the issue would say:\n\n${body}`);
    return 0;
  }

  const open = await github(`/repos/${owner}/${name}/issues?state=open&labels=${ISSUE_LABEL}&per_page=100`);
  const existing = open.find((issue) => issue.title === ISSUE_TITLE && !issue.pull_request);
  if (existing) {
    await github(`/repos/${owner}/${name}/issues/${existing.number}`, { method: "PATCH", body: { body } });
    console.log(`branches:report: ${stale.length} stale branch(es); updated issue #${existing.number}`);
  } else {
    const created = await github(`/repos/${owner}/${name}/issues`, {
      method: "POST",
      body: { title: ISSUE_TITLE, body, labels: [ISSUE_LABEL] },
    });
    console.log(`branches:report: ${stale.length} stale branch(es); opened issue #${created.number}`);
  }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
