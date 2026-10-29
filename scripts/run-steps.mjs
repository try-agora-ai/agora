import { spawn } from "node:child_process";

export async function runSteps(steps, concurrency, execute = runCommand) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new Error("Concurrency must be a positive integer");
  }
  let passed = true;
  let next = 0;
  async function worker() {
    while (next < steps.length) {
      const step = steps[next++];
      const started = performance.now();
      const { code, output } = await execute(step);
      console.log(
        `== ${step.name}\n${output}\n${code === 0 ? "ok" : "FAIL"} ${step.name} (${((performance.now() - started) / 1000).toFixed(2)}s)`,
      );
      passed = code === 0 && passed;
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, steps.length) }, worker));
  return passed;
}

function runCommand(step) {
  return new Promise((resolve) => {
    const child = spawn(step.command[0], step.command.slice(1), { cwd: step.cwd });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", (error) => {
      output += `${error.message}\n`;
    });
    child.on("close", (code) => {
      resolve({ code, output });
    });
  });
}
