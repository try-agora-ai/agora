/**
 * Ponto de entrada da telemetria: `node --import ./src/telemetry/register.ts <programa>`.
 *
 * Precisa rodar ANTES do programa porque a instrumentação automática troca funções de `node:http`,
 * `pg` e `@redis/client` no momento em que esses módulos são carregados. Em ESM isso depende de um
 * gancho de carregamento (`module.register`), que só vale para o que for importado depois dele.
 */
import { register } from "node:module";

if (process.env.OTEL_SDK_DISABLED !== "true") {
  // SPIKE_ESM_HOOK=off existe só para medir o que deixa de funcionar sem o gancho.
  if (process.env.SPIKE_ESM_HOOK !== "off") {
    register("@opentelemetry/instrumentation/hook.mjs", import.meta.url);
  }
  const { startTelemetry } = await import("./sdk.ts");
  startTelemetry();
}
