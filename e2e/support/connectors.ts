import { stackInfo } from "./stack.ts";

/** Holds only this run's Connectors process; a failed assertion must still let teardown and later requests finish. */
export async function withPausedConnectors(action: () => Promise<void>) {
  const pid = stackInfo().connectorsPid;
  process.kill(pid, "SIGSTOP");
  try {
    await action();
  } finally {
    process.kill(pid, "SIGCONT");
  }
}
