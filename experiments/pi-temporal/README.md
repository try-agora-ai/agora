# Experimento: o loop de agents do pi dentro de uma activity do Temporal

Investigação da issue [#7](https://github.com/try-agora-ai/agora/issues/7). **Não é código de produto**: nada aqui é importado por `apps/` ou `packages/`, e o resultado está escrito no comentário da issue.

## Rodar

Precisa de Node.js 24 e pnpm. Um comando, a partir da raiz do repositório:

```bash
cd experiments/pi-temporal && pnpm install && pnpm demo
```

`pnpm demo` sobe o servidor de desenvolvimento do Temporal pelo `@temporalio/testing` (`TestWorkflowEnvironment.createLocal()`, que baixa o binário da CLI na primeira vez), inicia um worker com um workflow e uma activity, e imprime o texto e o uso (tokens e custo) devolvidos pela activity.

- **Com o modelo real:** exporte `OPENAI_API_KEY` no ambiente antes do comando. A chave é lida pelo pi direto do ambiente; o experimento não a lê, não a imprime e não a grava. O modelo padrão é `gpt-4.1-nano` (troque com `PI_MODEL`).
- **Sem chave** (ou com `PI_PROVIDER=faux`): usa o provedor de teste do pi, sem rede e sem custo.

## Cenários

`pnpm scenario <nome>` roda um; `pnpm all` roda todos (cerca de dois minutos e meio; menos de um centavo de dólar com o modelo real).

| Cenário | O que mostra | Provedor |
| --- | --- | --- |
| `demo` | Texto e uso devolvidos por uma activity | real, se houver chave |
| `cancel` | O cancelamento do workflow chega ao `agent.abort()` e interrompe a chamada ao modelo; activity que lança e activity que devolve o parcial | real, se houver chave |
| `cancel-latency` | O cancelamento só chega na resposta de um heartbeat: 22s com o worker padrão, 0,1s com `maxHeartbeatThrottleInterval: 1s`, nunca sem heartbeat | faux |
| `heartbeat` | Geração de ~15s com `heartbeatTimeout` de 4s, sem e com heartbeat | faux |
| `tool` | O que o pi informa sobre uma tool em andamento quando o cancelamento chega (tool que respeita o sinal e tool que ignora) | faux, e real se houver chave |
| `crash` | `SIGKILL` no worker durante a geração e repetição em outro worker; `SIGTERM` com e sem `shutdownGraceTime` | faux (`CRASH_REAL=1` usa o real) |
| `serialization` | O resultado atravessa o conversor do Temporal intacto; o que acontece com `Date`, `Set`, `Map`, classe, `undefined` e `NaN` | real, se houver chave |
| `id-reuse` | Mesmo id de workflow iniciado duas vezes, com a política padrão e com `REJECT_DUPLICATE` | faux |

`pnpm bundle-check` empacota o workflow que importa só tipos do pi e um contraexemplo que importa um valor, e executa o contraexemplo.

Contra um servidor já no ar (`temporal server start-dev --port 17233 --headless`):

```bash
TEMPORAL_ADDRESS=localhost:17233 pnpm demo
```

## Mapa

| Arquivo | Papel |
| --- | --- |
| `src/workflows/index.ts` | Workflow: só orquestra; importa do pi apenas tipos |
| `src/activities/run-agent-turn.ts` | Activity: cria o `Agent` do pi, liga cancelamento e heartbeat, devolve objeto simples |
| `src/activities/serialization-probe.ts` | Activity que devolve valores que não são objeto simples |
| `src/worker-factory.ts`, `src/worker.ts` | Worker mínimo, sem opção de empacotamento; `worker.ts` roda em processo próprio |
| `src/scenarios.ts` | Os cenários |
| `src/bundle-check.ts`, `src/workflows-bad/` | Verificação do empacotamento e contraexemplo |

## Por que fora dos workspaces

O diretório tem `package.json`, `pnpm-workspace.yaml` e `pnpm-lock.yaml` próprios e não está em `apps/*` nem em `packages/*`. Assim, `pnpm install` na raiz não instala o Temporal nem o pi (cerca de 220 pacotes e um binário de 51 MB), o lockfile do produto não muda, e apagar o diretório remove o experimento inteiro. O custo: `pnpm verify` e o CI não instalam nem checam os tipos daqui (`pnpm typecheck` neste diretório faz isso); só o Biome da raiz cobre estes arquivos.

Os arquivos `.ts` rodam direto no `node`, sem `tsx` nem build: o Node 24 remove os tipos ao carregar.
