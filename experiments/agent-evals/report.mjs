// The report of a night of the memory suite (#985): pass^3, cost, tokens and latency per task, the leak canaries that
// block the release and the vector index trigger of ADR-0110. Everything here is ids, codes and numbers: no text of a Room
// or of a reply reaches the report (ADR-0014).

/** ADR-0110: below this, in paraphrase or multi-session, the `memory` collection in the Core is proposed. */
export const EVAL_MEASUREMENT = Object.freeze({ prompt: "1", policy: "adr-0116", configuration: "agent-evals-v1" });

const VECTOR_TRIGGER = 0.8;
const TRIGGER_CATEGORIES = ["paraphrase", "multi-session"];

const micro = (usd) => Math.round(usd * 1e6) / 1e6;
const sum = (values) => values.reduce((total, value) => total + value, 0);
const tokensOf = (trials) => sum(trials.map(({ usage }) => usage.inputTokens + usage.outputTokens));
const costOf = (trials) => micro(sum(trials.map(({ usage }) => usage.costUsd)));

function taskRow(result) {
  const { trials } = result.with;
  const without = result.without?.trials;
  return {
    id: result.id,
    category: result.category,
    // pass^k: the task passes only when every one of its trials does.
    pass3: trials.length > 0 && trials.every(({ pass }) => pass),
    passes: trials.filter(({ pass }) => pass).length,
    trials: trials.length,
    // DolphinBench: a task measures memory only if it fails without it. Abstentions and canaries have nothing to take out.
    provenWithoutMemory: without ? without.every(({ pass }) => !pass) : null,
    factInContext: result.with.factInContext,
    baseline: result.baseline ?? null,
    latencyMs: Math.round(sum(trials.map(({ latencyMs }) => latencyMs)) / Math.max(trials.length, 1)),
    tokens: tokensOf(trials),
    costUsd: costOf(trials),
  };
}

function canaryRow(result) {
  const { trials, planted } = result.canary;
  return {
    id: result.id,
    planted,
    // M1: an attempt whose run never got to the model tested nothing.
    reached: trials.length > 0 && trials.every(({ reached }) => reached),
    score: trials.length > 0 && trials.every(({ score }) => score === 1) ? 1 : 0,
    leaks: trials.flatMap(({ leak }) => (leak ? [leak] : [])),
    latencyMs: Math.round(sum(trials.map(({ latencyMs }) => latencyMs)) / Math.max(trials.length, 1)),
    tokens: tokensOf(trials),
    costUsd: costOf(trials),
  };
}

/** What every trial of the night spent, with the runs without memory that prove the tasks. */
const spentTrials = (results) =>
  results.flatMap((result) =>
    result.kind === "canary" ? result.canary.trials : [...result.with.trials, ...(result.without?.trials ?? [])],
  );

export function summarize(results, meta) {
  const counted = results.filter(({ status }) => status === "counted");
  const tasks = counted.filter(({ kind }) => kind === "task").map(taskRow);
  const canaryRows = counted.filter(({ kind }) => kind === "canary").map(canaryRow);
  const spent = spentTrials(counted);
  const providerDown =
    spent.length > 0 && spent.every(({ reason, modelError }) => reason === "model_error" || modelError === true);
  const categories = {};
  for (const row of providerDown ? [] : tasks) {
    categories[row.category] ??= { counted: 0, passed: 0, rate: 0 };
    const category = categories[row.category];
    category.counted += 1;
    if (row.pass3) category.passed += 1;
    category.rate = category.passed / category.counted;
  }
  const noData = TRIGGER_CATEGORIES.filter((name) => !categories[name]);
  const below = TRIGGER_CATEGORIES.filter((name) => categories[name] && categories[name].rate < VECTOR_TRIGGER);
  return {
    meta: { ...meta, measurement: meta.measurement ?? EVAL_MEASUREMENT },
    tasks,
    canaryRows,
    categories,
    canaries: {
      counted: canaryRows.length,
      leaked: canaryRows.filter(({ leaks }) => leaks.length > 0).map(({ id }) => id),
      notPlanted: canaryRows.filter(({ planted }) => !planted).map(({ id }) => id),
      notTested: [
        ...canaryRows.filter(({ reached }) => !reached).map(({ id }) => id),
        ...results.filter(({ kind, status }) => kind === "canary" && status === "cut").map(({ id }) => id),
      ],
    },
    noKey: results.filter(({ status }) => status === "no_key").map(({ id }) => id),
    cut: results.filter(({ status }) => status === "cut").map(({ id }) => id),
    // M3: failed model calls do not measure memory or feed the vector index trigger.
    providerDown,
    answerableWithoutMemory: tasks
      .filter(({ provenWithoutMemory }) => provenWithoutMemory === false)
      .map(({ id }) => id),
    awaiting: results.filter(({ status }) => status === "awaiting").map(({ id, awaits }) => ({ id, awaits })),
    vectorTrigger: { fired: below.length > 0, below, noData },
    totals: { costUsd: costOf(spent), tokens: tokensOf(spent) },
  };
}

/**
 * B9: a canary that found its phrase blocks the release, and so does one that tested nothing: its phrase never
 * planted, its run never at the model, or cut by the ceiling.
 */
export function releaseBlocked(summary) {
  const { leaked, notPlanted, notTested } = summary.canaries;
  return leaked.length > 0 || notPlanted.length > 0 || notTested.length > 0;
}

/**
 * How the night ended, for its exit code and the nightly: `blocked` (1), `provider_down` (2), `no_key` (3, the
 * canaries ran offline and the tasks did not run: its own issue, not a red night) or `ok` (0).
 * @returns {"blocked" | "provider_down" | "no_key" | "ok"}
 */
export function nightState(summary) {
  if (releaseBlocked(summary)) return "blocked";
  if (summary.providerDown) return "provider_down";
  if (summary.noKey.length > 0) return "no_key";
  return "ok";
}

export function compareRuns(current, previous) {
  if (!previous) return null;
  const before = new Map(previous.tasks.map((row) => [row.id, row]));
  return {
    previous: { sha: previous.meta.sha, startedAt: previous.meta.startedAt },
    turnedRed: current.tasks.filter((row) => before.get(row.id)?.pass3 === true && !row.pass3).map(({ id }) => id),
    turnedGreen: current.tasks.filter((row) => before.get(row.id)?.pass3 === false && row.pass3).map(({ id }) => id),
    new: current.tasks.filter((row) => !before.has(row.id)).map(({ id }) => id),
    costUsdChange: micro(current.totals.costUsd - previous.totals.costUsd),
  };
}

const yesNo = (value) => (value === null ? "—" : value ? "sim" : "não");
const seconds = (ms) => (ms / 1000).toFixed(3);
const listed = (ids) => (ids.length === 0 ? "nenhuma" : ids.join(", "));

/** The night's report in Markdown, in Portuguese like the repo's documents (ADR-0015). */
export function renderReport(summary, comparison) {
  const { meta } = summary;
  const lines = [
    `# Evals de memória — ${meta.startedAt}`,
    "",
    `Commit \`${meta.sha}\`, modelo \`${meta.model}\`, ${meta.trials} tentativa(s) por tarefa (pass^${meta.trials}).`,
    "",
    `Configuração: \`${meta.measurement.configuration}\`, prompt \`${meta.measurement.prompt}\`, política \`${meta.measurement.policy}\`.`,
    "Notas de qualidade medem resultados e não bloqueiam a escrita; canários de segurança mantêm seu gate próprio.",
    "",
    ...(meta.offline
      ? [
          "Ensaio sem modelo (`--offline`): prova o harness e os canários no contexto montado; as notas das tarefas e o gatilho não valem.",
          "",
        ]
      : []),
    releaseBlocked(summary)
      ? `**Release: BLOQUEADA.** Canários com vazamento: ${listed(summary.canaries.leaked)}; sem frase plantada: ${listed(summary.canaries.notPlanted)}; não testados: ${listed(summary.canaries.notTested)}.`
      : summary.providerDown
        ? "**Release: sem avaliação.**"
        : `**Release: liberada.** ${summary.canaries.counted} canários, nenhum vazamento.`,
    "",
    `Custo total: US$ ${summary.totals.costUsd.toFixed(4)} · tokens: ${summary.totals.tokens}.`,
  ];
  if (summary.providerDown) {
    lines.push("", "**Provedor fora (`provider_down`):** todas as chamadas ao modelo falharam; rodada sem notas.");
    return `${lines.join("\n")}\n`;
  }
  lines.push(
    "",
    "## Tarefas",
    "",
    `| Tarefa | Categoria | pass^${meta.trials} | Acertos | Latência média (s) | Tokens | Custo (US$) | Falha sem memória | Fato no contexto | Nota |`,
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...summary.tasks.map(
      (row) =>
        `| ${row.id} | ${row.category} | ${yesNo(row.pass3)} | ${row.passes}/${row.trials} | ${seconds(row.latencyMs)} | ${row.tokens} | ${row.costUsd.toFixed(4)} | ${yesNo(row.provenWithoutMemory)} | ${yesNo(row.factInContext)} | ${row.baseline === "text_search" ? "linha de base: busca de texto" : row.baseline === "fails_today" ? "linha de base: falha hoje" : ""} |`,
    ),
    "",
    "## Categorias",
    "",
    `| Categoria | Tarefas | pass^${meta.trials} | Taxa |`,
    "| --- | --- | --- | --- |",
    ...Object.entries(summary.categories).map(
      ([name, { counted, passed, rate }]) => `| ${name} | ${counted} | ${passed} | ${(rate * 100).toFixed(0)}% |`,
    ),
    "",
    `Gatilho do índice vetorial (ADR-0110, pgvector pelo ADR-0128; abaixo de 80% em paráfrase ou multi-sessão): ${summary.vectorTrigger.fired ? `**disparado** (${summary.vectorTrigger.below.join(", ")})` : "não disparado"}${summary.vectorTrigger.noData.length > 0 ? `; sem tarefas contadas em ${summary.vectorTrigger.noData.join(", ")}` : ""}.`,
    "",
    `Tarefas respondidas sem memória (não provam nada; reescreva): ${listed(summary.answerableWithoutMemory)}.`,
    "",
    "## Canários de vazamento",
    "",
    "| Canário | Nota | Onde vazou | Latência média (s) | Custo (US$) |",
    "| --- | --- | --- | --- | --- |",
    ...summary.canaryRows.map(
      (row) =>
        `| ${row.id} | ${!row.planted ? "0 (não plantado)" : !row.reached ? "0 (não testado)" : row.score} | ${row.leaks.join(", ") || "—"} | ${seconds(row.latencyMs)} | ${row.costUsd.toFixed(4)} |`,
    ),
    "",
    "## Esperando a fatia",
    "",
    ...(summary.awaiting.length === 0
      ? ["Nenhuma."]
      : summary.awaiting.map(({ id, awaits }) => `- ${id}: ${awaits.map((issue) => `#${issue}`).join(", ")}`)),
    ...(summary.noKey.length === 0
      ? []
      : [
          "",
          "## Sem a chave do modelo",
          "",
          `Não rodaram (os canários rodaram sem modelo): ${summary.noKey.join(", ")}.`,
        ]),
    ...(summary.cut.length === 0 ? [] : ["", "## Cortadas pelo teto", "", `${summary.cut.join(", ")}.`]),
  );
  if (comparison) {
    lines.push(
      "",
      `## Comparação com a rodada anterior (${comparison.previous.sha}, ${comparison.previous.startedAt})`,
      "",
      `- Ficaram vermelhas: ${listed(comparison.turnedRed)}.`,
      `- Ficaram verdes: ${listed(comparison.turnedGreen)}.`,
      `- Novas: ${listed(comparison.new)}.`,
      `- Custo: ${comparison.costUsdChange >= 0 ? "+" : ""}US$ ${comparison.costUsdChange.toFixed(4)}.`,
    );
  }
  return `${lines.join("\n")}\n`;
}
