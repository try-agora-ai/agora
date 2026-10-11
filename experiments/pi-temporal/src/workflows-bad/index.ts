// CONTRAEXEMPLO, usado só por `pnpm bundle-check`: um workflow que importa um VALOR do pi.
// Serve para mostrar o que o empacotador do Temporal faz quando a regra é quebrada.
import { Agent } from "@earendil-works/pi-agent-core";

export async function badWorkflow(): Promise<string> {
  return typeof Agent;
}
