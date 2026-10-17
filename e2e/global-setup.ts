import { startStack } from "./support/stack.ts";

// Playwright runs this once, before any test, and the function it returns once after the last one.
export default async function globalSetup(): Promise<() => Promise<void>> {
  return startStack();
}
