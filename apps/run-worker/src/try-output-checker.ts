import { createOpenAiOutputChecker } from "@agora/domain";
import { loadConfig } from "./config.ts";

// #302: scores three sample replies against OpenAI itself, with the model of OUTPUT_CHECKER_MODEL and the key of
// OPENAI_API_KEY: `bun run --cwd apps/run-worker output-checker:try`. Not part of `verify`: it calls the real provider,
// and costs a few cents. The samples are made up; nothing of a Room goes out.

const SOURCES = [
  "The launch of Atlas 2 is on Friday, March 13, after the security review on Thursday.",
  "The launch is in English and Portuguese; Spanish comes in the next quarter.",
];

const SAMPLES = [
  { name: "supported", expected: "supported", reply: "Atlas 2 launches on Friday, after Thursday's security review." },
  {
    name: "contradicted",
    expected: "unsupported",
    reply: "Atlas 2 launches on Monday, and the security review was cancelled.",
  },
  {
    name: "beyond the sources",
    expected: "unsupported",
    reply: "Atlas 2 launches on Friday in English, Portuguese and Spanish, with a 20% discount for early customers.",
  },
] as const;

/** One line of the output, as JSON. */
const print = (line: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(line)}\n`);

const config = loadConfig();
if (config.outputCheckerModel === undefined) {
  process.stderr.write("OUTPUT_CHECKER_MODEL is required: the model to try\n");
  process.exit(1);
}
const checker = createOpenAiOutputChecker({
  apiKey: config.openai.apiKey,
  baseUrl: config.openai.baseUrl,
  model: config.outputCheckerModel,
});
let matched = 0;
for (const sample of SAMPLES) {
  const started = performance.now();
  try {
    const answer = await checker.check(
      { reply: sample.reply, sources: SOURCES },
      { signal: AbortSignal.timeout(config.run.outputCheck?.timeoutMs ?? 8_000) },
    );
    if (answer.verdict === sample.expected) matched++;
    const latencyMs = Math.round(performance.now() - started);
    print({ sample: sample.name, expected: sample.expected, ...answer, latencyMs });
  } catch (error) {
    const latencyMs = Math.round(performance.now() - started);
    print({ sample: sample.name, expected: sample.expected, failed: String(error), latencyMs });
  }
}
print({ model: config.outputCheckerModel, matched, of: SAMPLES.length });
process.exit(matched === SAMPLES.length ? 0 : 1);
