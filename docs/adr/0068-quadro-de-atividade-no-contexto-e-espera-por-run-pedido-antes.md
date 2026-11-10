# ADR-0068: Toda geração recebe o quadro de atividade da Room, e o agent espera por um run pedido antes do seu pela tool `wait_for_run`, dentro do turno do modelo, lendo o Postgres até 10 minutos

Status: proposta; emendada (ADR-0069: o run `awaiting_approval` não terminou, e quem o espera continua esperando)
Data: 2026-10-25
Origem: #385. Aplica o épico #4 ("Decisões já tomadas (2026-10-25)": P2, E7 e E13). Emenda o ADR-0035 (um passo novo na indicação de escrita) e o ADR-0059 (uma seção nova no contexto, rotulada `room`); usa o ADR-0066 (agenda da Room).

## Contexto

Passo 4 da Demonstração da #4: "@Analista levanta os números e @Redator escreve o resumo". Os dois são pedidos na mesma mensagem e começam juntos pela agenda da Room (ADR-0066); o Redator precisa dos números do Analista. Até aqui cada run via só o histórico da Room até o seu pedido e as instruções (G1): nenhum agent sabia o que os outros faziam, nem podia esperar por eles, e o Redator postava antes, sem os números. Agent acionando agent fica para a v2; o que a #4 pede é que o próprio agent decida esperar, por tempo limitado, só por quem foi pedido antes dele, e siga sem ele se o outro falhar, for parado ou demorar.

## Decisão

- **O quadro de atividade no contexto (G1, emenda do ADR-0059).** Toda geração recebe na faixa D, depois das mensagens da conversa (#1028), junto à seção do contexto (#315), a seção "Activity board of this Room": os runs da Room que não terminaram (`queued` e `working`; a #386 acrescenta `awaiting_approval`), na ordem em que foram pedidos, cada um com o id público (`run_…`), o agent, o estado, quem pediu e onde está o pedido ("in the same message as you" ou a hora da mensagem, no formato das linhas do histórico), e se foi pedido antes ou depois deste run; o próprio run aparece como "this is you". O texto dos pedidos não entra: os de antes já estão no histórico, e os de depois o run não deve ler. A seção é um item de origem `room`, conferido pelo `checkRunContext` com os demais; só aparece quando outro run da Room está aberto, e conta no orçamento do contexto.
- **"Pedido antes" é a ordem do evento `queued` no log da Room.** Cada run tem o seu `run.state_changed` queued, gravado na mesma transação do run, com `event_id` derivado da mensagem e do agent (ou do run repetido, pelo "Try again"); o `seq` dele é a ordem do pedido. Os runs de uma mensagem são enfileirados na ordem das menções, então o mencionado antes é pedido antes. A leitura é pelo índice único `(room_id, event_id)`, só o `seq`. Um run gravado sem o seu queued (à mão, como o smoke das imagens semeia o dele) não tem ordem: fica fora do quadro e não pode ser esperado, e, se é o próprio run, ele não recebe quadro nem espera; nunca derruba a geração de outro run.
- **A tool `wait_for_run(run)` (P2).** Emenda #1028, aprovada pelo fundador em 2026-11-10: o Tool Gateway a oferece sempre nas Rooms, com instruções e definição estáveis em A. As instruções dizem para chamar somente quando houver no quadro um run anterior ativo de outro agent de cuja resposta este run dependa. Sem esse run, a chamada responde "There is no run to wait for.", não espera e conta um passo. Cada chamada: relê a versão das permissões da Room (G0, #305), como toda tool, e para com aviso fixo se mudou; aceita só um run da mesma Room, de outro agent, pedido antes deste (`seq` do queued menor), o que impede ciclo; o run anterior do mesmo agent fica de fora porque a agenda só inicia este depois que ele terminou (ADR-0066), e esperar por ele só gastaria a espera. Quando há um run anterior ativo, um alvo pedido depois, do mesmo agent, de outra Room, de outro workspace ou um id que não é de run recebe "You can wait only for a run of this Room asked before yours: nothing was waited for.", sem espera e sem passo. Depois disso a chamada é um passo dos limites do run (ADR-0036).
- **A espera lê o Postgres, dentro do turno do modelo.** A cada `RUN_WAIT_POLL_MS` (2 s) a tool relê o run esperado, até ele terminar ou `RUN_WAIT_MAX_MS` (10 min) passar. Devolve a resposta que ele postou, lida pelo `event_id` da resposta, dentro de `<run_reply source="room" run="run_…" agent="…">` (G1, origem `room`, com o fechamento da etiqueta quebrado dentro do texto); ou "The run of Analista ended without a reply (it failed | it stopped at a limit | it was stopped | its reply did not enter the Room): go on without it."; ou "The run of Analista is still working, and the wait is over: go on without it.". O agent segue e posta. Enquanto espera, o run continua `working`: conta no teto da Room e no tempo ativo (P2), o heartbeat do turno segue, e cada leitura dá sinal de vida ao vigia do stream parado (#37). O sinal do run (parada, cancelamento) encerra a espera.
- **`RUN_MODEL_TIMEOUT_MS` passa a 20 minutos.** O turno do modelo contém a espera; a configuração recusa um turno que não seja mais longo que `RUN_WAIT_MAX_MS`.
- **O passo `waiting_for_run` (emenda do ADR-0035).** Enquanto espera, o run guarda no `agent-step:<room>` do Valkey a entrada `<agent>:<run>:waiting_for_run:<início>:<agent esperado>` e a renova a cada leitura (`renewAgentStep`), porque a espera passa dos 60 s da expiração do passo. O `room.typing` leva `step: { kind: "waiting_for_run", agentId: "agent_…", elapsedMs }` (contrato em `packages/contracts`), e a Room mostra "Waiting for @Analista" com a #392; até lá, a web mostra o agent escrevendo.
- **Sem mudança no workflow.** A espera é uma tool da activity da geração; nenhum comando do workflow muda e nenhuma activity muda de assinatura, então os históricos gravados repetem sem `patched()`.
- **Observabilidade (E13, ADR-0014).** Span `execute_tool wait_for_run` com `agora.tool.outcome` (`answered`, `ended`, `timeout`, `not_waitable`, `permissions_changed`, `limit_reached`, `aborted`) e `agora.tool.waited_ms`; `agora.run.tool.call.count` conta por desfecho. A linha "run tool called" leva o run, o run esperado, a duração e o desfecho. Nunca o quadro nem a resposta esperada.

## Alternativas rejeitadas

- **Espera durável no workflow** (o run sai da activity e espera um sinal do outro run): pediria pausar e retomar a geração, como a aprovação da #386, para uma espera curta e de custo de modelo pequeno; o turno com heartbeat já sobrevive à queda do worker pela nova tentativa.
- **Ordem pelo `created_at` ou pelo id do run:** os runs de uma mensagem nascem no mesmo milissegundo, e o UUIDv7 não ordena dentro dele; o `seq` do queued é a ordem que a Room inteira vê.
- **Ordem pelo `trigger_seq`:** um "Try again" repete o pedido de uma mensagem antiga depois de runs de mensagens mais novas, e deixaria esperar por eles ao contrário.
- **Ref curta no quadro (`r1`, `r2`):** valeria só numa geração e esconderia do teste o run de outra Room; o id público é o mesmo da API e dos logs.
- **Mostrar o texto dos pedidos no quadro:** o de um pedido posterior não pode chegar ao run, e os anteriores já estão no histórico.

## Consequências

- Mais fácil: a #392 tem o passo com o agent esperado no `room.typing`; a #387 (parar) encerra a espera pelo sinal de sempre, e o esperado parado volta como "it was stopped".
- Mais difícil: cada geração lê os runs abertos da Room e o `seq` do queued de cada um; um run esperando ocupa um lugar da agenda e um turno de activity por até 10 minutos.
- O run cujo esperado terminou antes da sua geração começar não o vê no quadro, e a resposta dele está depois do seu pedido, fora do histórico: o quadro é dos runs abertos, como a #385 pede.
- Proibido: esperar por run pedido depois ou de outra Room; gravar o quadro ou a resposta esperada em log, span ou métrica.

## Como é conferido

- `packages/domain/src/modules/runs/activity-board.int.test.ts`: o quadro na ordem dos pedidos, entre a seção e as instruções, com estado, quem pediu, onde e antes ou depois; sem runs terminados, de outra Room ou de outro workspace; nenhum quadro para o run sozinho; o run sem queued fora do quadro, sem derrubar a geração.
- `packages/domain/src/modules/runs/wait-for-run.int.test.ts`: a resposta esperada rotulada, o passo contado, a Room vendo a espera e nada no log; a recusa do pedido depois, de outra Room, de outro workspace, do id inválido e do run anterior do mesmo agent (que nem faz a tool ser oferecida); o esperado que falha, para no limite ou é parado; o limite de tempo.
- `packages/domain/src/modules/rooms/agent-writing.int.test.ts` e `apps/api/src/routes/room-runs.routes.int.test.ts`: o passo com o agent esperado, renovado além de um minuto, e no `room.typing`.
- `apps/run-worker/src/workflows/wait-for-run.wf.test.ts`: os dois agents no Temporal com o modelo simulado, o Redator postando depois do Analista com os números dele, e postando sem eles quando o Analista falha.
- `apps/run-worker/src/telemetry.int.test.ts` e `packages/telemetry/src/trace-tool-call.unit.test.ts`: span, linha de log e contagem, sem o quadro (que nomeia a pessoa canário) nem a resposta.

## Quando rever

Com a v2 (agent acionando agent), se esperas longas pesarem no teto de 3 runs por Room, ou se `agora.tool.outcome = timeout` for frequente, o que pede a espera durável no workflow.

## Em linguagem simples

Cada agent passa a saber o que os outros agents da Room estão fazendo naquele momento: quem está trabalhando, quem está na fila e quem pediu. Se ele precisa do resultado de outro que foi chamado antes dele, pode esperar, e a Room mostra que ele está esperando. Quando o outro responde, ele usa a resposta; se o outro falhar, for parado ou demorar mais de 10 minutos, ele é avisado e responde sem ela. Nunca espera por quem foi chamado depois, para que dois agents não fiquem esperando um pelo outro.
