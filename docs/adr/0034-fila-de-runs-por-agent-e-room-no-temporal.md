# ADR-0034: Todo run entra por uma fila do agent na Room, que é um workflow do Temporal e inicia o run com o id dele

Status: proposta; emendada (ADR-0066)
Data: 2026-10-16
Origem: #18 (decisão do fundador em 2026-10-15, no comentário da issue: as filas de pedidos por agent nascem no Temporal desde o primeiro run)

## Contexto

No épico 1 cada menção vira um run independente, e nada espera. No épico 4 o mesmo agent passa a atender um pedido por vez numa Room, e o painel Activity (#103) mostra o que está trabalhando, na fila e feito. O fundador decidiu que o run já entra pela estrutura de fila agora, para o épico 4 só ligar a espera. O modelo de arquitetura (`architecture/model.c4`, Room Orchestrator) diz "uma fila por (Room, agent)". Quem inicia o run é a API, e quem o executa é o Run Worker, num processo à parte (ADR-0021).

## Decisão

- **A fila é um workflow por (Room, agent):** substituída pela agenda da Room (`roomScheduleWorkflow`, ADR-0066), que espera o run terminar e aplica os tetos; a fila fica registrada só para as execuções abertas. Era a `agentQueueWorkflow`, com id `queue_room_<id>_agent_<id>` (`agentQueueWorkflowId` em `packages/contracts/src/runs.ts`), na fila de tarefas `agent-runs` do Run Worker.
- **Todo run entra por ela:** quem lança um run (a porta `RunLauncher`, implementada em `packages/domain/src/adapters/temporal/`) manda o sinal `enqueueRun` por signal-with-start. O sinal inicia a fila quando ela não está aberta.
- **A fila inicia o run como workflow filho** (`agentRunWorkflow`) com o id do próprio run (`run_<id>`), `workflowIdReusePolicy: "REJECT_DUPLICATE"` e `parentClosePolicy: ABANDON`. `WorkflowExecutionAlreadyStartedError` é sucesso: o run já foi iniciado, talvez já terminou, e não roda de novo.
- **No épico 1 a fila não espera:** inicia cada run assim que ele chega e termina quando fica vazia. O próximo run a abre de novo. O épico 4 troca "iniciar e seguir" por "iniciar e esperar o run terminar" no mesmo laço, e a fila passa a durar enquanto houver pedido.
- **A fila só inicia runs.** O estado de cada run (`queued`, `working`, `done`) fica na tabela `run` e no log da Room; nada da fila é lido para mostrar a Room.
- **A linha do run é a fila de saída do lançamento.** A API grava o run `queued` e lança logo depois, fora da transação: é o caminho rápido. Se esse lançamento falha depois de a mensagem ser anunciada (o cliente já a confirmou pelo SSE e não reenvia), o run não se perde: um varredor no Run Worker (`relaunchQueuedRuns`, a cada `RUN_RELAUNCH_CHECK_INTERVAL_MS`) procura, em todos os workspaces, os runs ainda `queued` há mais de `RUN_RELAUNCH_AFTER_MS` (5 s por padrão), pergunta ao Temporal se o workflow do run existe e, se não existe, lança de novo pela fila, com o papel que quem pediu tem agora no workspace. Quem saiu do workspace não tem o run relançado; ele fica `queued` e o aviso de run parado o aponta. Lançar de novo nunca roda o agent duas vezes, porque o workflow do run tem o id do run e `REJECT_DUPLICATE`: dois varredores em corrida, ou o varredor e o caminho rápido, iniciam um workflow só.
- **O varredor mora no Run Worker, não na API.** É onde já roda o aviso de run parado, que lê as mesmas linhas; o worker já tem a configuração do Temporal e não atende requisições, então uma varredura lenta não atrasa ninguém; e ele está de pé sempre que há quem execute o run, que é quando relançar adianta. A API continua sem varredura periódica nenhuma.
- **O aviso de run parado avança por cursor.** Cada varredura continua de onde a anterior parou, na ordem de criação (`created_at`, `id`), página por página: todo run parado é avisado uma vez, quantos forem, e o mesmo run não é avisado de novo a cada varredura. O cursor fica na memória do processo; um worker que reinicia avisa outra vez, uma vez, os que continuam parados.
- **Do Temporal, o domínio só conhece o cliente,** e só em `adapters/temporal/`. Worker, workflows e activities ficam em `apps/run-worker`, que é a casca do Temporal como a API é a do HTTP (ADR-0009). `bun run check:deps` e o Biome impõem as duas fronteiras.

## Alternativas rejeitadas

- **Lançar dentro da transação que grava o run:** a regra é não fazer I/O externo dentro de transação, que segura o lock da Room; e o commit pode falhar depois do lançamento, deixando um workflow sem run.
- **Só o reenvio do cliente recupera o lançamento perdido:** o cliente confirma a mensagem pelo SSE e esvazia a fila dele; depois disso nada reenvia, e o run fica `queued` para sempre (achado da revisão do #167).
- **O varredor na API:** a API escala por requisições e teria varreduras repetidas em cada réplica sem ganho, além de misturar trabalho periódico com o atendimento.

- **A API iniciar o workflow do run direto, sem fila (o item 2 da #18 como estava escrito):** funciona no épico 1, mas no épico 4 a espera teria de ser montada em cima de um caminho que já está em produção, com runs em andamento nele. É o que o fundador pediu para evitar.
- **Uma fila por agent, em todas as Rooms:** o modelo de arquitetura pede uma fila por (Room, agent), e o painel Activity é de uma Room. Trocar é mudar só a função do id.
- **Uma fila de tarefas do Temporal por agent:** cada worker teria de escutar uma fila por agent, criada e removida em tempo de execução. Fila de tarefas do Temporal é roteamento para workers, não fila de pedidos.
- **O run pedir uma vaga a um workflow de trava (o padrão "mutex" do Temporal):** o run seria iniciado direto, como pede a issue, mas teria de mandar sinal à trava e esperar a resposta já no épico 1, com um vai e volta a mais por run e um estado a mais para testar.
- **Prioridade e justiça das filas de tarefas (`fairnessKey` por agent):** reparte o worker entre agents, mas não faz um agent esperar o próprio pedido anterior.

## Consequências

- ADR-0072 (#520): as activities curtas do começo do run são locais, com `patched()` e replay; os trechos do commit ao modelo e o TTFT são medidos sem conteúdo.

- O workflow do run continua com o id do run e com `REJECT_DUPLICATE`: lançar de novo o mesmo run, inclusive depois de ele terminar, não roda o agent outra vez (`agent-run.wf.test.ts`).
- Cada run custa, no Temporal, um workflow a mais (a fila) e um sinal. Uma fila que recebe muitos runs seguidos faz `continueAsNew` quando o Temporal sugere.
- Um run cuja linha foi gravada e cujo lançamento falhou (a API caiu entre os dois, ou o Temporal estava fora) é relançado pelo varredor em alguns segundos, sem ação do cliente; o reenvio da mesma mensagem também lança de novo, e o aviso de run parado (`run stuck`) aponta o que sobrar.
- Cada varredura pergunta ao Temporal por cada run `queued` há mais de alguns segundos, inclusive pelos que já têm workflow e esperam um worker. No épico 1 isso é pouco; se a fila de `queued` crescer, a varredura passa a guardar quem já foi conferido.
- `REJECT_DUPLICATE` só vale dentro do período de retenção do namespace (spike #7). Por isso o reenvio de uma mensagem só lança de novo um run que ainda está `queued`; um run que já começou ou terminou não é lançado outra vez, nem depois da retenção.
- Fica proibido iniciar o workflow de um run por fora da fila do agent.

## Como é conferido

- `apps/run-worker/src/workflows/agent-run.wf.test.ts`: o run lançado roda como o workflow com o id do run; lançar de novo depois do fim não roda o agent outra vez e é sucesso, com uma única execução do workflow.
- `apps/run-worker/src/workflows/relaunch.wf.test.ts`: o lançamento falha depois de a mensagem estar no log; dois varredores em corrida, ambos sem achar o workflow, relançam, e o run vai a `queued`, `working`, `done` com uma chamada ao modelo e uma execução do workflow.
- `packages/domain/src/modules/runs/relaunch-runs.int.test.ts`: o varredor relança de todos os workspaces, espera os segundos de folga, não relança run com workflow nem run `working`, atravessa mais de uma página (101 runs) e não relança o run de quem saiu do workspace.
- `packages/domain/src/modules/runs/stuck-runs.int.test.ts`: 101 runs parados são avisados uma vez cada; a varredura seguinte avisa só o que parou depois.
- `scripts/check-deps.mjs` (`check-deps.test.mjs`): `packages/domain` só aceita `@temporalio/client`; a API não depende do Temporal.
- Biome (`biome.json`): `@temporalio/*` só em `packages/domain/src/adapters/temporal/` (e só o cliente) e em `apps/run-worker`.
- "Nenhum run é iniciado por fora da fila": só revisão.

## Quando rever

Quando o épico 4 ligar a espera, se a fila precisar de estado próprio que o Postgres não tem; ou se o número de runs simultâneos de um agent numa Room tornar o histórico da fila grande demais mesmo com `continueAsNew`.

## Em linguagem simples

Cada agent tem, em cada Room, uma fila de pedidos guardada no Temporal, o serviço que garante que o trabalho termina mesmo se um servidor cair. Hoje a fila não faz ninguém esperar: cada pedido começa na hora, como antes. Ela existe agora para que, quando o agent passar a atender um pedido por vez, baste mudar uma linha em vez de refazer o caminho. O custo é um pequeno passo a mais no Temporal por pedido; o risco é a fila ficar parada sem ninguém perceber, e por isso um run parado gera um aviso. Se o pedido for gravado e o Temporal não o receber, o Run Worker percebe em alguns segundos e entrega de novo; entregar duas vezes não faz o agent responder duas vezes.
