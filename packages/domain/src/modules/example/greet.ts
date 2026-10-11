import type { Deps } from "../../deps.ts";

export type Greeting = { message: string; servedAt: Date };

/** Caso de uso de exemplo: mostra o caminho contrato → rota → caso de uso → resposta. */
export function greet(deps: Pick<Deps, "clock">, input: { name: string }): Greeting {
  return { message: `Hello, ${input.name}!`, servedAt: deps.clock.now() };
}
