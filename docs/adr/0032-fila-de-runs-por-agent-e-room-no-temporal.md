# ADR-0032: Todo run entra por uma fila do agent na Room, que é um workflow do Temporal e inicia o run com o id dele

Status: proposta
Data: 2026-10-16
Origem: #18 (decisão do fundador em 2026-10-15, no comentário da issue: as filas de pedidos por agent nascem no Temporal desde o primeiro run)

## Contexto

No épico 1 cada menção vira um run independente, e nada espera. No épico 4 o mesmo agent passa a atender um pedido por vez numa Room, e o painel Activity (#103) mostra o que está trabalhando, na fila e feito. O fundador decidiu que o run já entra pela estrutura de fila agora, para o épico 4 só ligar a espera. O modelo de arquitetura (`architecture/model.c4`, Room Orchestrator) diz "uma fila por (Room, agent)". Quem inicia o run é a API, e quem o executa é o Run Worker, num processo à parte (ADR-0021).

## Decisão

- **A fila é um workflow por (Room, agent):** `agentQueueWorkflow`, com id `queue_room_<id>_agent_<id>` (`agentQueueWorkflowId` em `packages/contracts/src/runs.ts`), na fila de tarefas `agent-runs` do Run Worker.
- **Todo run entra por ela:** quem lança um run (a porta `RunLauncher`, implementada em `packages/domain/src/adapters/temporal/`) manda o sinal `enqueueRun` por signal-with-start. O sinal inicia a fila quando ela não está aberta.
- **A fila inicia o run como workflow filho** (`agentRunWorkflow`) com o id do próprio run (`run_<id>`), `workflowIdReusePolicy: "REJECT_DUPLICATE"` e `parentClosePolicy: ABANDON`. `WorkflowExecutionAlreadyStartedError` é sucesso: o run já foi iniciado, talvez já terminou, e não roda de novo.
- **No épico 1 a fila não espera:** inicia cada run assim que ele chega e termina quando fica vazia. O próximo run a abre de novo. O épico 4 troca "iniciar e seguir" por "iniciar e esperar o run terminar" no mesmo laço, e a fila passa a durar enquanto houver pedido.
- **A fila só inicia runs.** O estado de cada run (`queued`, `working`, `done`) fica na tabela `run` e no log da Room; nada da fila é lido para mostrar a Room.
- **Do Temporal, o domínio só conhece o cliente,** e só em `adapters/temporal/`. Worker, workflows e activities ficam em `apps/run-worker`, que é a casca do Temporal como a API é a do HTTP (ADR-0009). `bun run check:deps` e o Biome impõem as duas fronteiras.

## Alternativas rejeitadas

- **A API iniciar o workflow do run direto, sem fila (o item 2 da #18 como estava escrito):** funciona no épico 1, mas no épico 4 a espera teria de ser montada em cima de um caminho que já está em produção, com runs em andamento nele. É o que o fundador pediu para evitar.
- **Uma fila por agent, em todas as Rooms:** o modelo de arquitetura pede uma fila por (Room, agent), e o painel Activity é de uma Room. Trocar é mudar só a função do id.
- **Uma fila de tarefas do Temporal por agent:** cada worker teria de escutar uma fila por agent, criada e removida em tempo de execução. Fila de tarefas do Temporal é roteamento para workers, não fila de pedidos.
- **O run pedir uma vaga a um workflow de trava (o padrão "mutex" do Temporal):** o run seria iniciado direto, como pede a issue, mas teria de mandar sinal à trava e esperar a resposta já no épico 1, com um vai e volta a mais por run e um estado a mais para testar.
- **Prioridade e justiça das filas de tarefas (`fairnessKey` por agent):** reparte o worker entre agents, mas não faz um agent esperar o próprio pedido anterior.

## Consequências

- O workflow do run continua com o id do run e com `REJECT_DUPLICATE`: lançar de novo o mesmo run, inclusive depois de ele terminar, não roda o agent outra vez (`agent-run.wf.test.ts`).
- Cada run custa, no Temporal, um workflow a mais (a fila) e um sinal. Uma fila que recebe muitos runs seguidos faz `continueAsNew` quando o Temporal sugere.
- Um run cuja linha foi gravada e cujo lançamento falhou (a API caiu entre os dois) fica `queued`: o reenvio da mesma mensagem lança de novo, e o aviso de run parado (`run stuck`) aponta o que sobrar.
- `REJECT_DUPLICATE` só vale dentro do período de retenção do namespace (spike #7). Por isso o reenvio de uma mensagem só lança de novo um run que ainda está `queued`; um run que já começou ou terminou não é lançado outra vez, nem depois da retenção.
- Fica proibido iniciar o workflow de um run por fora da fila do agent.

## Como é conferido

- `apps/run-worker/src/workflows/agent-run.wf.test.ts`: o run lançado roda como o workflow com o id do run; lançar de novo depois do fim não roda o agent outra vez e é sucesso, com uma única execução do workflow.
- `scripts/check-deps.mjs` (`check-deps.test.mjs`): `packages/domain` só aceita `@temporalio/client`; a API não depende do Temporal.
- Biome (`biome.json`): `@temporalio/*` só em `packages/domain/src/adapters/temporal/` (e só o cliente) e em `apps/run-worker`.
- "Nenhum run é iniciado por fora da fila": só revisão.

## Quando rever

Quando o épico 4 ligar a espera, se a fila precisar de estado próprio que o Postgres não tem; ou se o número de runs simultâneos de um agent numa Room tornar o histórico da fila grande demais mesmo com `continueAsNew`.

## Em linguagem simples

Cada agent tem, em cada Room, uma fila de pedidos guardada no Temporal, o serviço que garante que o trabalho termina mesmo se um servidor cair. Hoje a fila não faz ninguém esperar: cada pedido começa na hora, como antes. Ela existe agora para que, quando o agent passar a atender um pedido por vez, baste mudar uma linha em vez de refazer o caminho. O custo é um pequeno passo a mais no Temporal por pedido; o risco é a fila ficar parada sem ninguém perceber, e por isso um run parado gera um aviso.
