// Usage: node scripts/check-pr-size.mjs [<pr-description-file>] [--base <ref>]
import { changedLineCount, readPrContext, reasonProblem, visibleText } from "./pr-context.mjs";

const context = readPrContext(process.argv.slice(2), process.env);
if (context.skip) {
  console.log(`check:pr-size: skipped, ${context.skip}`);
} else {
  const lines = changedLineCount(context);
  const reasons = [...visibleText(context.body).matchAll(/^[ \t]*(?:[-*+][ \t]+)?PR grande:[ \t]*(.*)$/gimu)];
  const justified = reasons.some((match) => reasonProblem(match[1]) === undefined);
  if (lines > 400 && !justified) {
    console.error(
      `Pull request changes ${lines} non-generated lines; the limit is 400. ` +
        'Split it or add "PR grande: <motivo>" to the description with a reason of at least three words.',
    );
    process.exitCode = 1;
  } else {
    console.log(`check:pr-size: ${lines} non-generated changed lines`);
  }
}
