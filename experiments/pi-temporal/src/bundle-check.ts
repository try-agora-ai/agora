// Ponto 2 da issue: o empacotador de workflows do Temporal (webpack + swc) com um workflow que importa
// só TIPOS do pi, e com o contraexemplo que importa um VALOR.
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode, DefaultLogger, Runtime, Worker } from "@temporalio/worker";

const out = (line: string) => process.stdout.write(`${line}\n`);
const logger = new DefaultLogger("ERROR");

for (const dir of ["workflows", "workflows-bad"]) {
  const workflowsPath = fileURLToPath(new URL(`./${dir}/index.ts`, import.meta.url));
  out(`\n--- bundleWorkflowCode(src/${dir}/index.ts) ---`);
  try {
    const startedAt = Date.now();
    const { code } = await bundleWorkflowCode({ workflowsPath, logger });
    const mentions = (needle: string) => code.split(needle).length - 1;
    out(`ok em ${Date.now() - startedAt}ms; tamanho ${(code.length / 1024).toFixed(0)} KiB`);
    out(
      `módulos do pi dentro do pacote: pi-ai=${mentions("node_modules/@earendil-works/pi-ai")} pi-agent-core=${mentions("node_modules/@earendil-works/pi-agent-core")}`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const lines = message.split("\n").filter((line) => line.trim() !== "");
    out(`FALHOU (${lines.length} linhas de erro). Primeiras linhas:`);
    out(lines.slice(0, 14).join("\n"));
  }
}

// O contraexemplo não só empacota: ele roda. Nada no Temporal barra o import; a regra precisa de lint.
out("\n--- executando o workflow do contraexemplo (importa um valor do pi) ---");
Runtime.install({ logger });
const env = await TestWorkflowEnvironment.createLocal();
try {
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: "bundle-check",
    workflowsPath: fileURLToPath(new URL("./workflows-bad/index.ts", import.meta.url)),
  });
  const result = await worker.runUntil(
    env.client.workflow.execute("badWorkflow", { taskQueue: "bundle-check", workflowId: `bad-${Date.now()}` }),
  );
  out(`badWorkflow concluiu e devolveu typeof Agent = "${result}"`);
} finally {
  await env.teardown();
}
process.exit(0);
