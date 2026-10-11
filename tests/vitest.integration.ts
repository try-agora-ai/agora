import { fileURLToPath } from "node:url";
import { WORKERS } from "./constants.ts";

const here = (file: string): string => fileURLToPath(new URL(file, import.meta.url));

/**
 * Configuração de teste dos pacotes que usam Postgres e Redis reais.
 * `name` vira parte do nome dos bancos de teste do pacote.
 */
export function integrationTest(name: string) {
  return {
    name,
    include: ["src/**/*.test.ts"],
    globalSetup: [here("./global-setup.ts")],
    setupFiles: [here("./setup.integration.ts")],
    maxWorkers: WORKERS,
  };
}
