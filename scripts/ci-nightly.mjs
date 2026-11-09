// The nightly run (#818, ADR-0087): the whole suite and the journeys on `development`, which catch what the selection
// of `ci:local` let through and what breaks between pull requests. It runs on infrastructure of its own: the shared one
// may be down after a reboot, and it must not load what the authors are using. Since ADR-0114 it also mutates what
// entered `development` since the mutation baseline, which no pull request mutates.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import {
  closeIssue,
  e2eSettler,
  NIGHTLY_CONTEXT,
  NIGHTLY_ISSUE,
  openOrUpdateIssue,
  postStatus,
  prepareCheckout,
  requireLock,
  runPipeline,
  sh,
  stateDir,
  waitForQuiet,
} from "./ci-local.mjs";
import { fullPlan } from "./ci-plan.mjs";
import { nextBaseline, readBaseline, reportPath, writeBaseline } from "./mutation-nightly.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const TAIL_LINES = 60;
export const MUTATION_ISSUE = "Mutantes sobreviventes na development";

/**
 * Where the night's mutation starts, and the baseline to seed. ADR-0114: never from an old base. With no baseline yet,
 * development's night seeds it at its own commit and mutates nothing; a try on another ref neither reads nor seeds it,
 * since its commits are not development's.
 *
 * @returns {{ since: string, seed?: { sha: string, proven: {} } }}
 */
export function mutationStart({ baseline, sha, tryRef }) {
  if (tryRef) return { since: sha };
  if (baseline) return { since: baseline.sha };
  return { since: sha, seed: { sha, proven: {} } };
}

/** One line per survivor, with the pull request that brought it in, and the files the run could not judge. */
export function mutationIssueBody({ since, head, survivors, unproven }) {
  const source = ({ pr, commit }) => (pr === undefined ? `commit \`${commit.slice(0, 7)}\`` : `#${pr}`);
  const parts = [
    `A mutação noturna do que entrou na \`development\` entre \`${since}\` e \`${head}\` não terminou limpa (ADR-0114). Cada mutante vivo pede um teste que o mate, no pull request de origem ou num novo; um mutante equivalente leva a marca do ADR-0075.`,
  ];
  if (survivors.length > 0) {
    parts.push(
      [
        "| Arquivo e linha | Mutator | Resultado | PR |",
        "| --- | --- | --- | --- |",
        ...survivors.map(
          (each) => `| \`${each.file}:${each.line}\` | ${each.mutator} | ${each.status} | ${source(each)} |`,
        ),
      ].join("\n"),
    );
  }
  if (unproven.length > 0) {
    parts.push(
      `Sem prova (a rodada do arquivo não terminou):\n\n${unproven
        .map(({ file, code, reason }) => `- \`${file}\`: exit ${code}, ${reason.replaceAll("`", "'")}`)
        .join("\n")}`,
    );
  }
  return parts.join("\n\n");
}

/** Survivors go to their own issue, which stays open until a night mutates clean. */
function reportMutation({ sha, mutation, report, resolve }) {
  if (mutation.survivors.length > 0 || mutation.unproven.length > 0) {
    report(MUTATION_ISSUE, mutationIssueBody(mutation));
  } else {
    resolve(MUTATION_ISSUE, `A mutação noturna de \`${mutation.since}\` a \`${sha}\` não deixou sobreviventes.`);
  }
}

/** Keeps the issue readable: the end of each failed step, without terminal colors. */
export function issueBody({ sha, failed, lines, tail, logPath }) {
  const end = stripVTControlCharacters(tail).split("\n").slice(-TAIL_LINES).join("\n").replaceAll("```", "'''");
  return [
    `A rodada noturna falhou em \`${sha}\`, no passo **${failed.join(", ")}**.`,
    `Passos:\n\n\`\`\`\n${lines.join("\n")}\n\`\`\``,
    `Fim da saída (completa em \`${logPath}\`, na máquina da rodada):\n\n\`\`\`\n${end}\n\`\`\``,
  ].join("\n\n");
}

export const EVALS_KEY_ISSUE = "Evals de memória sem a chave do modelo";
export const evalsReportPath = () => join(stateDir(), "nightly-evals.json");

/**
 * The whole suite, the mutation among it when `mutationSince` says where it starts, then the memory evals (#985): real
 * model calls, so only here, never in a pull request's run. Last, so the suite's steps never wait for the model. A
 * canary that leaks makes the step and the night red, which blocks the promotion (ADR-0087).
 *
 * @param {{ mutationSince?: string }} [options]
 */
export const nightlyPlan = (root, options = {}) => [
  ...fullPlan(root, options),
  { name: "evals:memory", command: ["bun", "run", "evals:memory", "--state-file", evalsReportPath()] },
];

/**
 * #985: the evals without the model's key ran their canaries offline and left the model's tasks out. That is the
 * machine's setup, not the code: its own issue, and the night is not red for it, as long as no canary leaked.
 */
const evalsWithoutKey = (name, evals) => name === "evals:memory" && evals?.state === "no_key";

function reportEvals({ sha, evals, report, resolve }) {
  if (evals.state === "no_key") {
    report(
      EVALS_KEY_ISSUE,
      `A rodada noturna em \`${sha}\` não tinha \`OPENAI_API_KEY\` no \`.env\` do checkout da noturna. Os canários de vazamento rodaram sem modelo e passaram; as tarefas de memória (${evals.noKey.length}) ficaram sem rodar. Ponha a chave comercial no \`.env\` do \`agora-wt-ci\`.`,
    );
  } else {
    resolve(EVALS_KEY_ISSUE, `As evals de memória rodaram com o modelo em \`${sha}\`.`);
  }
}

/** @returns {Promise<boolean>} whether the run was green */
export async function runNightly({
  sha,
  plan,
  prepare,
  settler,
  report,
  resolve,
  status,
  log,
  mutationReport = () => undefined,
  evalsReport = () => undefined,
  advance = () => undefined,
}) {
  const logPath = join(stateDir(), "nightly.log");
  status(sha, "pending", "running locally");
  const checkout = await prepare({ sha, ownInfra: true, logPath });
  try {
    const { failed, lines, tail } = await runPipeline(plan(), {
      exec: checkout.exec,
      quiet: waitForQuiet,
      keepGoing: true,
      settleE2e: settler({ checkout, label: `nightly-${new Date().toISOString().slice(0, 10)}` }),
    });
    log(`${lines.join("\n")}\n${failed.length === 0 ? "NIGHTLY_OK" : "NIGHTLY_FAIL"} ${sha}`);
    let mutation;
    try {
      mutation = mutationReport();
    } catch (error) {
      log(`could not read the mutation report: ${error.message}`);
    }
    // A report of another commit is an old one.
    if (mutation?.head !== sha) mutation = undefined;
    let evals;
    try {
      evals = evalsReport();
    } catch (error) {
      log(`could not read the evals report: ${error.message}`);
    }
    if (evals?.head !== sha) evals = undefined;
    const red = failed.filter((name) => !evalsWithoutKey(name, evals));
    // The status first: GitHub's issues being away must not turn the night's result into something else.
    status(
      sha,
      red.length === 0 ? "success" : "failure",
      red.length === 0
        ? `whole suite passed${red.length < failed.length ? "; memory evals without the model's key" : ""}`
        : `failed: ${red.join(", ")}`,
    );
    if (mutation) advance(mutation);
    // Survivors have their issue: a night red only by them does not tell the authors that the base is red.
    const broken = red.filter((name) => !(name === "mutation" && mutation));
    try {
      if (mutation) reportMutation({ sha, mutation, report, resolve });
      if (evals) reportEvals({ sha, evals, report, resolve });
      if (broken.length > 0) report(NIGHTLY_ISSUE, issueBody({ sha, failed, lines, tail, logPath }));
      else {
        resolve(
          NIGHTLY_ISSUE,
          red.length === 0
            ? `A rodada noturna passou em \`${sha}\`.`
            : `A rodada noturna em \`${sha}\` só ficou vermelha pela mutação, que tem issue própria.`,
        );
      }
    } catch (error) {
      log(`could not update the issues: ${error.message}`);
    }
    return red.length === 0;
  } finally {
    await checkout.close();
  }
}

if (import.meta.main) {
  requireLock();
  const ref = process.env.AGORA_CI_NIGHTLY_REF ?? "origin/development";
  // A try on another ref proves nothing about development, and may not be on GitHub at all.
  const status = process.env.AGORA_CI_NIGHTLY_REF
    ? () => undefined
    : (commit, state, description) => {
        // GitHub being away must not cost the night its run: without the status, a promotion is refused anyway.
        try {
          postStatus(NIGHTLY_CONTEXT, commit, state, description);
        } catch (error) {
          console.error(`could not post the nightly status: ${error.message}`);
        }
      };
  const sha = sh("git", ["rev-parse", ref], { cwd: repoRoot });
  const history = join(stateDir(), "nightly-history.txt");
  mkdirSync(stateDir(), { recursive: true });
  const tryRef = Boolean(process.env.AGORA_CI_NIGHTLY_REF);
  const baseline = tryRef ? undefined : readBaseline();
  const { since, seed } = mutationStart({ baseline, sha, tryRef });
  if (seed) writeBaseline(seed);
  rmSync(reportPath(), { force: true });
  rmSync(evalsReportPath(), { force: true });
  const started = new Date().toISOString();
  let green = false;
  try {
    green = await runNightly({
      sha,
      plan: () => nightlyPlan(repoRoot, { mutationSince: since }),
      prepare: prepareCheckout,
      settler: e2eSettler,
      report: openOrUpdateIssue,
      resolve: closeIssue,
      status,
      log: console.log,
      mutationReport: () => (existsSync(reportPath()) ? JSON.parse(readFileSync(reportPath(), "utf8")) : undefined),
      evalsReport: () =>
        existsSync(evalsReportPath()) ? JSON.parse(readFileSync(evalsReportPath(), "utf8")) : undefined,
      advance: tryRef ? () => undefined : (report) => writeBaseline(nextBaseline(baseline ?? seed, report)),
    });
  } catch (error) {
    // The machine could not run the suite. That is not the code's fault, but a silent night hides it just the same.
    status(sha, "error", `could not run: ${error.message}`);
    openOrUpdateIssue(NIGHTLY_ISSUE, `A rodada noturna não conseguiu rodar em \`${sha}\`: ${error.message}`);
    throw error;
  } finally {
    appendFileSync(history, `${started}\t${new Date().toISOString()}\t${sha}\t${green ? "green" : "red"}\n`);
  }
  process.exitCode = green ? 0 : 1;
}
