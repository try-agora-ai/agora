# ADR-0063: Todo run entra pela agenda da Room, que atende um pedido por vez por agent e até 3 runs por Room, e os tetos da mensagem são conferidos na transação dela

Status: proposta
Data: 2026-10-25
Origem: #383. Aplica o épico #4 ("Decisões já tomadas (2026-10-25)": P1, E6 e E13). Substitui partes do ADR-0034.

## Contexto

O ADR-0034 pôs todo run numa fila por (Room, agent), a `agentQueueWorkflow`, que iniciava cada run ao chegar: dois pedidos ao mesmo agent rodavam juntos, e nada limitava agents por mensagem, runs por Room nem o tamanho da fila. O épico #4 pede que o mesmo agent atenda um pedido por vez na Room, que agents diferentes trabalhem em paralelo, que uma Room tenha no máximo 3 runs trabalhando, que o run que vai aguardar aprovação libere o lugar e, ao voltar, passe à frente, e que a mensagem com mais de 3 agents, ou com um agent que já tem 5 pedidos esperando, seja recusada inteira (P1).

## Decisão

- **Uma agenda por Room, no lugar da fila por agent.** `roomScheduleWorkflow`, id `schedule_room_<id>` (`roomScheduleWorkflowId` em `packages/contracts/src/runs.ts`), na fila de tarefas `agent-runs`. A porta `RunLauncher` manda o sinal `enqueueRun` por signal-with-start, como antes; a agenda inicia o run como filho com o id do run, `REJECT_DUPLICATE` e `parentClosePolicy: ABANDON`, e "já iniciado" é sucesso.
- **Duas regras.** A agenda inicia um pedido quando o agent dele não tem run ativo nessa Room e a Room tem menos de `ROOM_MAX_ACTIVE_RUNS` (3) ativos. Os pedidos começam na ordem em que chegaram, cada um assim que o agent dele e a Room permitem: o pedido de um agent livre não espera atrás do de um agent ocupado. O teto vem da configuração do Run Worker, lido pela activity local `runSettings` no começo de cada execução da agenda.
- **Sinais.** `enqueueRun` (um pedido novo; o de um run que a agenda já tem é ignorado), `runParked` (o run foi aguardar aprovação: libera o agent e o lugar), `runResume` (a decisão chegou: o run passa à frente de todos os pedidos esperando) e `runFinished` (o run terminou). Ao run que volta, quando as regras permitem, a agenda manda `slotGranted`. A agenda guarda os aguardando aprovação e não termina enquanto houver um.
- **Um estado por run, e cada sinal é uma transição dele** (1ª rodada da revisão). Na agenda, cada run está num estado só: esperando o primeiro início, ativo, aguardando aprovação ou voltando, até sair quando termina (`ScheduledRuns`, em `apps/run-worker/src/workflows/scheduled-runs.ts`, sem I/O). Um sinal só move o run a partir do estado de que ele é transição; repetido ou atrasado, não muda nada. `runParked` e `runResume` levam o número da espera do run, a partir de 1, contado pelo próprio run: um `runParked` de uma espera que a agenda já ouviu é ignorado (não libera o lugar de novo depois do `slotGranted`), e um `runResume` que chega antes do `runParked` da mesma espera fica guardado no run e vale quando o `runParked` chegar. O estado do `continueAsNew` leva esses números (`park`, `resumed`).
- **O fim de cada run, por três caminhos.** A agenda ouve o fim do filho que iniciou na mesma execução, e o próprio run manda `runFinished` à agenda ao terminar, cancelado inclusive, porque o filho iniciado antes de um `continueAsNew` não é mais filho da execução nova. Liberar duas vezes não muda nada. O sinal do run entra por `patched("room-schedule-383")` e só sai quando o pai do run é a agenda da Room dele: o run iniciado pela fila antiga, e o replay de um anterior, não mudam de histórico. O run encerrado à força (terminate, tempo limite) depois de um `continueAsNew` não manda nada e não é filho da execução que o carrega: enquanto um pedido espera lugar e nenhum pode começar, a agenda manda, a cada `ROOM_SCHEDULE_CHECK_INTERVAL_MS` (60 s), o sinal `scheduleCheck` a cada run ativo que não é filho dela, e o que não recebe (o Temporal recusa sinal a execução fechada) sai da agenda. O run não tem handler para esse sinal: só importa se ele chegou. A checagem entra por `patched("room-schedule-check-383")`; as execuções gravadas antes não têm temporizador (`histories/before-schedule-check/`).
- **`continueAsNew`** quando o Temporal sugere, logo depois de iniciar um run, com o estado só de ids e o `traceparent` de cada pedido esperando (#196): `{ waiting, resuming, active, parked }`. O teste de uma agenda que continua depois de cada evento prova que o estado passa e que o run que termina depois libera o agent.
- **O varredor pergunta à agenda.** Um run esperando a vez não tem workflow ainda. `isLaunched` passa a receber a Room do run: confere o workflow do run e, se não existe, pergunta à agenda pela consulta `scheduledRuns`, que devolve os ids que ela tem (esperando, voltando, ativos e aguardando aprovação). Assim o varredor do ADR-0034 não relança a cada 5 s um run que só espera a vez. Relançar continua sem rodar o agent de novo.
- **A `agentQueueWorkflow` continua registrada** até não haver execução aberta (ela não espera, então esvazia logo), e os históricos dela continuam no replay (`histories/before-383/`). Ela sai no fim a fim do épico.
- **Tetos da mensagem no escritor único.** `MESSAGE_MAX_AGENTS` (3) e `AGENT_MAX_QUEUED_RUNS` (5) ficam na configuração da API (`agentRequestCaps` em `Deps`). A `postMessage` aceita do Room Orchestrator dois passos dentro da transação do `appendEvent`, sob a trava da Room: `admit`, depois de conferir as menções, conta os agents chamados e, no Postgres, os runs `queued` de cada um nessa Room, e recusa a mensagem inteira com `too_many_agents` ou `agent_queue_full` (com o agent); `queue`, depois de inserir a mensagem, grava os runs dela (`queueRunsIn`, pelo `appendEventIn`), na mesma transação. Os eventos dos runs são anunciados depois do commit, com a mensagem; o lançamento continua fora da transação.
- **Os runs entram na transação da mensagem**, e não mais numa transação seguinte, porque o teto da fila só é exato se quem conta e quem grava seguram a mesma trava: com duas transações, duas mensagens ao mesmo tempo contavam 4 e gravavam 6. O reenvio de uma mensagem já gravada não passa por `admit` nem `queue`: acha os runs que existem e relança o que ainda está `queued`, como antes.
- **Recusa na API** com 409 e o código (`too_many_agents`, `agent_queue_full` com `mention` do agent); o log `room message refused` leva só ids e o motivo.
- **Telemetria (E13).** `agora.schedule.wait`, o tempo em `queued` de cada run até trabalhar, e `agora.schedule.active`, quantos runs trabalham na Room quando um começa, ele incluído: dois histogramas sem atributo nenhum (nem workspace, nem Room, nem agent), gravados pelo `markRunWorking` na primeira vez. As recusas entram no log de mensagens recusadas por motivo.

## Alternativas rejeitadas

- **Esperar o filho na fila por agent e um semáforo por Room à parte (o padrão "mutex" do Temporal):** dois lugares para a mesma decisão e mais sinais entre eles; o park e o resume teriam de passar pelos dois.
- **Contar a fila no Temporal (uma consulta à agenda na hora da mensagem):** a mensagem seria aceita ou recusada por um estado fora da transação dela, e uma consulta a um worker dentro da trava da Room é I/O externo dentro de transação.
- **Manter os runs numa transação depois da mensagem e reconferir o teto lá:** a mensagem já estaria gravada, e a recusa não seria mais "inteira".
- **Só o sinal do run, sem ouvir o fim do filho:** um run encerrado à força (terminate) não manda nada e deixaria o agent ocupado para sempre na execução que o iniciou.
- **Só ouvir o fim do filho, sem o sinal do run:** a agenda perde o fim de todo filho iniciado antes de um `continueAsNew`.
- **Uma activity que espera o fim do run pelo cliente do Temporal:** mais uma porta no domínio, uma activity longa com heartbeat por run carregado, para o mesmo efeito que um sinal recusado dá dentro da workflow.
- **Não continuar como nova com runs ativos:** numa Room sempre ocupada a agenda nunca continuaria, e o run que volta da aprovação depois de um `continueAsNew` não seria filho de ninguém do mesmo jeito.
- **Distinguir a cópia do `runParked` sem número:** uma segunda espera legítima do mesmo run e a cópia atrasada da primeira chegam iguais.

## Consequências

- Um run pode ficar `queued` por muito tempo, atrás de outros do mesmo agent: o aviso de run parado (`RUN_STUCK_AFTER_MS`, 10 min) passa a apontar também o run que só espera a vez. Fica como está até a tela de estados (#392) e o quadro de atividade (#385).
- A contagem dos `queued` lê os runs da Room pelo índice `(room_id, trigger_seq, agent_id)`; se as Rooms acumularem muitos runs, cabe um índice parcial `WHERE status = 'queued'`.
- Ninguém manda `runParked` nem `runResume` ainda: quem manda é o run que aguarda aprovação, na #386. O teste da agenda os manda direto.
- A frase "Mention up to 3 agents in one message." do `detail` usa o valor padrão; a web decide pelo código.
- O run iniciado por um worker antigo durante o deploy não manda `runFinished`: a agenda que o iniciou ouve o fim dele e, depois de um `continueAsNew`, a checagem o acha fechado.
- A checagem soma ao histórico do run um sinal por intervalo enquanto ele bloqueia um pedido, limitado pelo tempo total do run (`RUN_MAX_DURATION_MS`).
- Um run aguardando aprovação encerrado à força depois de um `continueAsNew` não segura lugar, mas fica na agenda, que não termina enquanto ele estiver lá. Checar quem aguarda aprovação por até 24 h somaria um sinal por minuto ao histórico do run; fica para a #386, que traz a espera.

## Como é conferido

- `apps/run-worker/src/workflows/room-schedule.wf.test.ts`: o segundo pedido ao mesmo agent espera o primeiro; dois agents trabalham juntos; com três ocupados o quarto espera e outra Room, de outro workspace, não; o `runParked` libera o agent e a Room e o `runResume` passa à frente com `slotGranted`; depois do `continueAsNew` o run que termina libera o agent, e o estado é só de ids; o reenvio de um run esperando ou terminado roda uma vez, e o run esperando conta como lançado; a cópia do `runParked` depois do `slotGranted` não libera nada; o `runResume` antes do `runParked` vale quando ele chega; o run terminado libera o agent, antes e depois do `continueAsNew`.
- `apps/run-worker/src/workflows/scheduled-runs.unit.test.ts`: a tabela das ordens dos sinais, com cópias, atrasos e terminação forçada antes e depois do `continueAsNew` (os três roteiros da revisão e todas as ordens de um park, sua cópia, seu resume e um `continueAsNew`), conferindo no máximo 3 trabalhando, um por agent, e nenhum lugar preso.
- `apps/run-worker/src/workflows/replay.wf.test.ts`: os históricos da agenda (inclusive a que acha pela checagem um run terminado) e dos runs dela, os da agenda antes da checagem (`before-schedule-check`) e os da fila antiga e dos runs dela (`before-383`), com e sem os interceptors.
- `packages/domain/src/modules/runs/agent-request-caps.int.test.ts`: 4 agents recusados sem gravar nada, 3 aceitos, o sexto pedido recusado sem gravar nada, o run que trabalha libera o lugar, duas mensagens ao mesmo tempo pelo último lugar (uma entra), e a fila de outro workspace não conta.
- `packages/domain/src/modules/runs/select-agents.unit.test.ts`: a tabela dos tetos.
- `apps/api/src/routes/room-agents.routes.int.test.ts`: os 409 com os códigos e o agent nomeado.
- `packages/telemetry/src/schedule-metrics.unit.test.ts`, `packages/domain/src/modules/runs/run-start.int.test.ts` e `apps/run-worker/src/telemetry.int.test.ts`: as métricas sem atributo e sem o texto das mensagens.

## Quando rever

Quando a Room precisar de prioridade entre pedidos além do "quem volta da aprovação passa à frente" (reordenar a fila), ou quando a contagem dos `queued` aparecer na latência da mensagem.

## Em linguagem simples

Cada Room tem agora uma agenda: o mesmo agent atende um pedido por vez, agents diferentes trabalham juntos, e no máximo três trabalham ao mesmo tempo na Room; o resto espera na ordem em que chegou. Quem para para esperar uma aprovação libera o lugar e, quando a decisão chega, é o próximo. Uma mensagem que chama mais de três agents, ou um agent que já tem cinco pedidos esperando ali, é recusada inteira, e a contagem é feita junto com a gravação da mensagem, para que duas pessoas ao mesmo tempo não passem do limite.
