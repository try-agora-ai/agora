import type { Deps } from "../../deps.ts";

export type Greeting = { message: string; servedAt: Date };

/** Example use case: shows the path contract → route → use case → response. */
export function greet(deps: Pick<Deps, "clock">, input: { name: string }): Greeting {
  return { message: `Hello, ${input.name}!`, servedAt: deps.clock.now() };
}
