# Temporal: workflows e activities

Leia ao criar ou alterar um workflow ou uma activity. O código de referência é `apps/run-worker` (#18): `workflows/agent-queue.ts`, `workflows/agent-run.ts` e `activities/index.ts`.

## O que pode entrar num arquivo de workflow

| Pode | Não pode |
| --- | --- |
| `@temporalio/workflow` (`proxyActivities`, `sleep`, `condition`, `uuid4`, `patched`, sinais, queries) | `node:*`, `fetch`, `crypto.randomUUID`, `process.env` |
| `import type * as activities from "../activities/index.ts"` | a implementação das activities |
| tipos e funções puras de `@agora/contracts` | `@agora/domain` (traz `pg` e Redis) |
| iterar lista ou mapa com ordem estável | estado mutável de módulo, logger da aplicação, leitura de configuração |
| `sleep` e `condition` para esperar | o global `Temporal` (API de datas do ECMAScript): lê o relógio real, não o do histórico (temporalio/sdk-typescript#2269); o lint barra em `apps/run-worker/src/workflows/` |

O código do workflow é reexecutado a partir do histórico. Tudo o que pode dar resultado diferente numa segunda execução precisa estar numa activity.

O empacotador de workflows do Temporal não barra um valor importado: ele o empacota e roda (spike #7). Quem barra é o Biome, com `biome/workflow-value-imports.grit` em `apps/run-worker/src/workflows/`.

## Regras

- Toda chamada de activity tem `startToCloseTimeout`. Activity longa, como um turno do modelo, tem `heartbeatTimeout` e chama `heartbeat()` por relógio (`setInterval`), não por token: o modelo pode ficar calado. Sem heartbeat, o Temporal só percebe que o worker morreu quando o timeout total estoura, e o cancelamento nunca chega.
- O cancelamento só chega à activity na resposta de um heartbeat, e o SDK agrupa heartbeats: o worker leva `maxHeartbeatThrottleInterval` baixo (2 s), senão o cancelamento leva uns 24 s. A activity repassa `Context.current().cancellationSignal` à porta e classifica o desfecho por `cancellationDetails` (`cancelRequested` ou `workerShutdown`), não pelo que o terceiro respondeu. Nos dois casos lança `CancelledFailure`; em `workerShutdown`, o Temporal a repete em outro worker.
- A activity do modelo tem `cancellationType: WAIT_CANCELLATION_COMPLETED` e `retry.maximumAttempts`: o padrão do Temporal não tem limite, e cada tentativa paga a geração de novo. Recusa do provedor (400, 401, 404) é `ApplicationFailure.nonRetryable`; só falha passageira (429, 5xx, rede) é repetida.
- O valor que a activity devolve é um objeto simples montado por ela: `Date` vira texto, `Map` e `Set` viram `{}`, classe perde os métodos e `undefined` some.
- Argumentos e retornos são pequenos: ids, não conteúdo. A conversa é lida do Postgres dentro da activity.
- O `auth` vai como argumento, e a activity revalida a permissão antes de agir.
- Activity que escreve usa uma chave de idempotência derivada do workflow. O `event_id` passado ao `appendEvent` é algo como `${workflowId}:${step}`, para que uma repetição não duplique o evento.
- A activity devolve `Result` como objeto simples. Só ela lança, e só para falha que o Temporal deve repetir.
- Sinal serve para controle (parar, cancelar). Mensagens da Room não viajam por sinal.
- Nomes de fila, de workflow e a função que monta o id ficam em `packages/contracts`, para quem inicia e quem executa usarem o mesmo valor.

## Id e idempotência

```ts
// packages/contracts/src/runs.ts
export const runWorkflowId = (runId: string): string => toPublicId("run", runId); // the workflow id is the run's
```

- O id não carrega nome, email nem texto de mensagem.
- Inicie com a política de reuso que rejeita duplicata. Com a política padrão, um início repetido depois que o run terminou executa o agent de novo.
- O run não é iniciado direto: ele entra pela fila do agent na Room, que o inicia como workflow filho com essa política (ADR-0032).
- "Já iniciado" é sucesso, não erro: quem chamou segue em frente.

## Mudar um workflow que pode estar rodando

Use `patched()` para o trecho alterado e mantenha o caminho antigo até não haver execuções abertas nele. Trocar a ordem de activities sem isso passa nos testes novos e quebra a reexecução das execuções antigas. Um teste de replay com históricos reais no CI é o que detecta esse erro.

## Armadilhas

- `ignoreModules` para "resolver" erro de empacotamento transforma o módulo num stub que só falha quando o caminho é executado. Mova o import para uma activity.
- Workflow não exportado em `workflows/index.ts`: o início funciona e a execução nunca anda.
- Activity não idempotente: um timeout depois do commit e antes da confirmação reexecuta e posta a mensagem duas vezes.
- `console.log` em activity sai sem correlação; use o logger recebido em `deps`.
- Activity que perdeu o heartbeat continua gerando (e gastando) no worker: sem heartbeat, ela não fica sabendo que expirou.
- `@temporalio/proto` em ESM pede import default (`import proto from "@temporalio/proto"`); os outros pacotes `@temporalio/*` aceitam import nomeado.
- `node --watch` no worker: no Node 24.18 ou mais novo, o worker cai com "Got completion for unknown requestId" (temporalio/sdk-typescript#2196, aberta). A API usa `--watch` no `dev`; o worker não copia o padrão e é reiniciado à mão.
