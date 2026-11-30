// The only file of the end-to-end tests and the demo that reads or writes environment variables.

/** What every process of the stack gets from the machine: where to find programs, and the caches under HOME. */
export const machineEnv = () => ({ PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" });

const STACK_VARIABLE = "AGORA_E2E_STACK";

/** What the tests need to reach the stack. */
export type StackInfo = {
  webUrl: string;
  /** Where the spec changes the fake Notion while the Connectors keep it in sync (#261). */
  sourcesControlUrl: string;
  /** #1412: where the spec delivers the fake Stripe's waiting webhooks to the API. */
  paymentsControlUrl: string;
  /** The fake of Linear's MCP server, for an Owner adding it as another MCP server (#390), and the token it takes. */
  toolServer: { url: string; token: string; callsUrl: string };
  /**
   * Where the Core sends its spans, on 127.0.0.1 (#332): nothing listens there until a spec starts its receiver on
   * this port, so the Core's spans before that are dropped.
   */
  coreTelemetryPort: number;
  /** The API's log, one JSON line per entry, from its start (#312): where the LogMailer says what it did not send. */
  apiLogFile: string;
  /** The Connectors' JSON output, with the roots diagnostic correlation of this run only. */
  connectorsLogFile: string;
  /** The environment of the run worker, except where its model provider is: the test starts the worker. */
  workerEnv: Record<string, string>;
  /** #1340: the API's environment, for a spec that runs an operator's command (`ops:plan`) against this stack. */
  apiEnv: Record<string, string>;
};

/** Playwright's workers inherit the environment the global setup leaves: that is how they find the stack. */
export function shareStack(info: StackInfo): void {
  process.env[STACK_VARIABLE] = JSON.stringify(info);
}

export function sharedStack(): StackInfo {
  const raw = process.env[STACK_VARIABLE];
  if (!raw) throw new Error("The end-to-end stack is not up: run the tests with `bun run test:e2e`");
  return JSON.parse(raw);
}

/** `bun run demo:model`: where it listens and how long each reply takes. */
export const demoModelConfig = () => ({
  port: Number(process.env.DEMO_MODEL_PORT ?? 4010),
  delayMs: Number(process.env.DEMO_MODEL_DELAY_MS ?? 15_000),
});
