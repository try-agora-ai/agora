import { demoModelConfig } from "./support/config.ts";
import { FakeModel } from "./support/fake-model.ts";

// `bun run demo:model` (#23): the model provider of the walkthrough in docs/DEVELOPMENT.md, for a demo without an OpenAI key. Every
// request gets the same reply after DEMO_MODEL_DELAY_MS (15 s by default), long enough to restart the run worker in
// the middle of it in step 5. The conversation it receives is never printed (ADR-0014).

const { port, delayMs } = demoModelConfig();
const REPLY =
  "Here is what you agreed on: the release notes are ready by Thursday, support hears about it on Thursday " +
  "afternoon, and the launch ships on Friday morning.";

const model = new FakeModel({
  fallback: () => ({ kind: "reply", text: REPLY, after: new Promise((resolve) => setTimeout(resolve, delayMs)) }),
});
const url = await model.start(port);
process.stdout.write(`demo model: listening on ${url}, replying after ${delayMs} ms. Ctrl+C stops it.\n`);
process.stdout.write(`demo model: start the run worker with OPENAI_BASE_URL=${url}\n`);
process.on("SIGINT", () => void model.stop().then(() => process.exit(0)));
process.on("SIGTERM", () => void model.stop().then(() => process.exit(0)));
