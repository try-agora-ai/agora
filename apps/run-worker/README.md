# apps/run-worker

O worker de execução durável dos agents, sobre o Temporal (#18). É uma casca de transporte, como `apps/api`: os workflows só orquestram, e as activities chamam os casos de uso de `@agora/domain`. Sem Hono, sem banco nem modelo direto.

## O que tem aqui

| Arquivo | O que faz |
| --- | --- |
| `src/main.ts` | Lê a configuração, conecta ao Temporal e sobe o worker. O SDK encerra o worker em `SIGTERM` e `SIGINT`. |
| `src/config.ts` | Único lugar que lê variáveis de ambiente. A lista está no README da raiz, em "Configuração". |
| `src/instrument.ts` | Carregado com `node --import` antes do worker: liga a telemetria quando há `OTEL_EXPORTER_OTLP_ENDPOINT` (ADR-0033). |
| `src/worker.ts` | Monta o worker: fila de tarefas `agent-runs`, activities e workflows (do código-fonte ou pré-empacotados), com o interceptor do Temporal para OpenTelemetry e o sink dos spans dos workflows. |
| `src/traced-agent-runtime.ts` | Põe cada resposta do modelo no span `chat <modelo>`, com tokens, custo e duração (#173). |
| `src/workflows/` | `agentQueueWorkflow`, a fila do agent na Room (ADR-0034), e `agentRunWorkflow`, o run: `working`, a vez do modelo, `done`. Só importam tipos do domínio e das activities: o lint recusa um valor (`biome/workflow-value-imports.grit`). |
| `src/activities/` | Mudam o estado do run e chamam o modelo pela porta `AgentRuntime`, com heartbeat por relógio. |
| `bundle-workflows.ts` | Pré-empacota os workflows no build, para a imagem. |
| `prune-dependencies.ts` | Na imagem, deixa no `node_modules` só o que o bundle não leva: `@temporalio/*`. |
| `help/` | A documentação de uso do Ágora, em inglês, para quem usa o produto: a única fonte da Skill "Agora help" (ADR-0083). Vai na imagem e é lida do disco, sem rede. Muda no pull request que muda a tela que ela descreve. |

## Rodar

`bun run dev`, na raiz, sobe o servidor de desenvolvimento do Temporal (pelo `compose.yaml`) e este worker junto com a API e a web. O worker não usa `node --watch`: o SDK cai com ele (temporalio/sdk-typescript#2196). Depois de mudar o código, reinicie.

Os testes (`bun run --filter @agora/run-worker test`) sobem o próprio servidor do Temporal pelo SDK (`TestWorkflowEnvironment.createLocal()`, com o binário em `~/.cache/agora/temporal`; `bun run temporal:prepare` o baixa antes, para o download não contar no tempo de um teste, #1139) e precisam do Postgres e do Valkey do `bun run infra:up`. O provedor de modelos é sempre falso nos testes.

O `replay.wf.test.ts` reexecuta os históricos gravados em `src/workflows/histories/` contra o código atual dos workflows. Quando uma mudança de workflow deve mudar o histórico, primeiro faça os históricos gravados passarem no replay (com `patched()`: são as execuções que podem estar abertas no staging); depois grave-os de novo com `bun run histories:record`, dentro de `apps/run-worker`, e versione o que ele escreve. O comando sobe o próprio Temporal de teste, com activities falsas, e apaga e reescreve as pastas `with-interceptors` e `without-interceptors`.

## Imagem

`docker build -f apps/run-worker/Dockerfile -t agora-run-worker .`, a partir da raiz. A base é `node:24-slim`: o binário nativo do Temporal só existe para glibc e não carrega no alpine. O worker não cabe num arquivo único, como a API: o bundle deixa `@temporalio/*` de fora, e a imagem leva esses pacotes no `node_modules`. `scripts/smoke-images.sh` sobe a imagem contra o servidor de desenvolvimento do Temporal e conclui um run.
