# ADR-0071: Um membro ativo para um run por rota própria: quem parou fica no run sob a trava da Room, o workflow ouve o sinal e termina sem postar nada, depois da ação em curso; o run da fila é retirado sob a mesma trava e nunca trabalha

Status: proposta; emendada (#1158)
Data: 2026-10-26
Origem: #387. Aplica o épico #4 ("Decisões já tomadas (2026-10-25)": P10, P13, E8, E12 e E13). Emenda os ADRs 0037, 0040 e 0069.

## Contexto

Até a #387, um run só parava pelo cancelamento do Temporal (ADR-0037), que posta o texto parcial com o aviso "was stopped before finishing." e não diz quem parou. O épico #4 pede que qualquer membro ativo da Room pare um run trabalhando, esperando outro run ou aguardando aprovação, sem postar nada da resposta, nem o parcial; que uma ação em execução termine antes da parada, para o registro ser exato; que o pedido de aprovação pendente saia como "Not needed"; que a Room diga quem parou e o que já tinha sido feito em outras ferramentas; e que um pedido ainda na fila seja retirado sem nunca começar. A agenda da Room (ADR-0066) inicia cada run como filho e não lê o Postgres.

## Decisão

- **Rota própria.** `POST /rooms/:roomId/runs/:runId/stop`, com o `eventId` do cliente. `canStopRun` no `policy`: membro ativo da Room, quem pediu o run ou não; nunca um agent, nem o Owner que só lê (403), nem o suspenso (404, como quem não lê a Room). Run de outra Room ou de outro workspace, 404. Run terminado, 409 `run_not_stoppable`. Resposta `{ outcome }`: 200 `removed_from_queue` ou 202 `stopped`.
- **Tudo é decidido sob a trava da Room**, com o estado do run lido ali:
  - `queued`: `queued → cancelled` com o outcome novo `removed_from_queue` e `run.stopped_by`, o `run.state_changed` (`reason: removed_from_queue`, `stoppedBy`) e a entrada `run.stopped` do log de auditoria, na mesma transação. A agenda não sabe da retirada: quando chega a vez, inicia o workflow do run, e o `markRunWorking` recusa quem não está `queued`; para o run retirado, a recusa tem o tipo `RunRemovedFromQueue`, e o workflow termina na hora, com `removed_from_queue`, liberando o agent e o lugar para o próximo da fila.
  - `working` ou `awaiting_approval`: grava `run.stopped_by` (só o primeiro; um segundo pedido responde `stopped` sem gravar nada) e a entrada `run.stopped`. Depois do commit, a porta `RunLauncher` manda ao workflow o sinal `stopRun`, sem argumentos: quem parou está no run.
  - Terminado: `run_not_stoppable`.
- **O workflow, ao ouvir o sinal,** cancela o escopo da rede de segurança, que leva a geração em curso (e, com ela, a espera por outro run, que é uma tool dentro do turno do modelo, ADR-0068), e sai da espera pela decisão e da espera pelo lugar de volta na agenda. Uma `executeAction` em curso já roda em `nonCancellable` (ADR-0069) e termina `executed` ou `failed`; a geração seguinte não começa, porque o escopo está cancelado. O que o turno do modelo devolveu, resposta inteira, parcial ou pausa, não vai à Room. O fim é a activity nova `endStoppedRun`, também em `nonCancellable`.
- **`endStoppedRun`** cancela o pedido pendente do run (`pending → cancelled`, com `approval.cancelled` pelo sistema, com `stoppedBy`), de modo que aprovar depois dá `approval_not_pending`; uma aprovação `approved` cuja ação não começou vai a `interrupted` (`action.finished interrupted`) e nunca começa. Depois, `working | awaiting_approval → cancelled` com o outcome novo `stopped` e o `run.state_changed` (`reason: stopped`, `stoppedBy`, e `actions`: as aprovações `executed` do run, pelo nome da Tool e da operação do pedido, lidas sob a trava; lista vazia quando nada foi feito em outras ferramentas), na mesma transação. Repetida, responde como o run terminou.
- **Cerca no banco.** A parada aceita vence todo efeito que ainda não começou. O CAS `approved → executing`, sob a trava da Room, escolhe `interrupted` quando `run.stopped_by` já está gravado; só o estado `executing` devolvido autoriza a chamada da Tool. O CAS de encerramento (também o post e o fim sem resposta, por recusa, limite ou falha) exige que o run não esteja parado: perdendo para a parada, o encerramento usa `endStoppedRun`, com `stoppedBy`. Uma ação que já passou pelo CAS termina em `nonCancellable`. O post da resposta e o pedido de aprovação leem `run.stopped_by` sob a mesma trava em que já conferem o gate: com quem parou gravado, não escrevem nada e terminam o run por `endStoppedRun`. Assim, um sinal perdido, ou que chega com o post já agendado, não deixa a resposta entrar na Room. O reenvio da parada manda o sinal de novo.
- **Idempotência.** O `eventId` vai na entrada `run.stopped` do log de auditoria (coluna `event_id`, com índice único parcial): o reenvio responde como o pedido respondeu, mesmo com o run já terminado, e manda o sinal de novo; um `eventId` de outra pessoa ou de outro run é `event_id_conflict`. O evento do run retirado tem o id derivado do run (`stateEventId(run, "cancelled")`), um por run.
- **Forma do workflow.** Na 1ª revisão do #514, `patched("stop-effects-387")` acrescenta a saída pela parada depois de `resumeAfterDecision`: o histórico anterior, que agendava a ação depois do sinal, continua repetindo essa ordem, e o CAS da activity protege o efeito. `patched("stop-387")`, escrito no começo dos passos do run: o run de antes não age sobre o sinal, que lá chegava sem handler, e o replay de `before-stop/` prova isso, inclusive com um histórico em que o run recebeu o sinal e depois foi cancelado pelo Temporal. `markRunWorking` mantém a assinatura; o run de antes que encontrar um run retirado falha, como já falhava com um run fora de `queued`.
- **Registro (E12).** `run.stopped` no log de auditoria, com a Room, o run, quem parou e o `eventId`, nunca conteúdo.
- **Telemetria (E13).** `agora.run.stop.count` com `agora.run.stopped_from` (`queued`, `working`, `awaiting_approval`), contado pela rota quando o pedido parou o run; o log "run stopped" com ids, quem parou e o estado; "approval cancelled" e "run state changed" com ids e contagens. Nenhum texto do modelo, argumento ou resultado.

## Emenda (#1158): o run parado oferece Try again

Decisão do orquestrador, por delegação do fundador em 2026-11-18, revisável na revisão conjunta do staging. Na revisão das jornadas de 2026-11-17, quem parou por engano tinha de mencionar o agent de novo, enquanto o run que falha oferece Try again.

- **Onde.** Na própria linha da parada ("Ana stopped Atlas.", "Ana removed the request to Atlas from the queue."), um "Try again" para quem pode, até um run repetir o parado. O run parado continua sem linha de atenção e sem Dismiss: uma segunda linha diria de novo o que a da parada já diz.
- **O efeito e quem pode.** Os do ADR-0040: `retryRun` grava, sob a trava da Room, um run `queued` para a mesma mensagem e o mesmo agent, com `retry_of` e o queued com `retryOf`; `canRetryRun` decide (quem pediu o run e os admins da Room, membros ativos), com as mesmas recusas (Room arquivada, agent fora da Room ou arquivado, conversa pessoal com run trabalhando). Quem parou sem ter pedido não repete.
- **Nada é reescrito.** O run parado fica `cancelled` com `stopped` ou `removed_from_queue`, e o evento da parada fica como foi gravado. Ele não ganha `dismissed_at`, que o `run_dismissed_status_check` só admite em run com linha: o que diz que já foi repetido é o run com `retry_of` apontando para ele, e o que garante uma repetição só são o `event_id` derivado do run repetido e o índice único em `retry_of`, como no ADR-0040. Sem migration.
- **Contrato.** `GET /rooms/:roomId/runs/attention` passa a listar também o run parado que nenhum run repete, como `cancelled` com `reason` `stopped` ou `removed_from_queue`, com `canDismiss` falso e `canRetry` pela regra acima; a web o usa só para o botão da linha da parada. A web é o único cliente e sai no mesmo deploy.
- **A lista e a repetição decidem igual.** O `canRetry` da lista confere o mesmo que `retryRun` confere do agent (ativo e capaz de responder na Room, `canAgentAnswer`), para a linha nunca oferecer um Try again que daria 409; vale também para a linha do run que falhou. Enquanto uma linha está sem Try again, a web lê a lista de novo quando chega o fim de um run mais novo que o log carregado, mesmo sem ter visto esse run trabalhando, porque é aí que o ADR-0097 libera a repetição na conversa pessoal.
- **Fora.** Retomar o run do ponto em que parou. O cancelamento do Temporal sem pessoa (`nothing_posted`, ADR-0037) continua só com Dismiss.
- **Conferido em** `packages/domain/src/modules/runs/retry-stopped-run.int.test.ts` (parado e retirado da fila, cliques simultâneos, quem pode, Dismiss recusado, outro workspace, log intacto), `apps/api/src/routes/room-runs.routes.int.test.ts` e `apps/web/src/components/agora/room-stopped-run-retry.test.tsx`.

## Alternativas rejeitadas

- **O cancelamento do Temporal com o autor no motivo:** o ADR-0037 posta o parcial, e mudar esse caminho quebraria o cancelamento sem pessoa (operação, limpeza), que continua como está.
- **A agenda pular o run retirado por conta própria:** ela não lê o Postgres, e um sinal à agenda pode chegar depois de ela já ter iniciado o run; o `markRunWorking` sob a trava é o lugar onde as duas ordens dão o mesmo resultado.
- **Só o sinal, sem cerca no banco:** um sinal perdido, ou que chega depois de o post ser agendado, deixaria a resposta entrar.
- **Cancelar o workflow inteiro:** cancelaria também a `executeAction` em curso no que ela tem de cancelável, e terminaria `CANCELLED`, sem a ordem "a ação termina, depois o run para".
- **A aprovação `approved` não começada ficar `approved`:** o varredor de decisões não ouvidas e quem lê o registro a veriam como pendente de execução para sempre.
- **Postar o parcial, como o ADR-0037, ou só quem pediu e os admins pararem, como o Dismiss:** contra a decisão P10 do épico.

## Consequências

- `run` ganha `stopped_by` e os outcomes `stopped` e `removed_from_queue` (em `cancelled`); o run retirado termina sem `started_at`; `audit_entry` ganha `run.stopped`, com `run_id` e `event_id`; o log da Room ganha `approval.cancelled` e o `run.state_changed` com `stoppedBy` e `actions` (migration `0036_stop_run.sql`).
- A porta `RunLauncher` ganha `tellStop`; o Run Worker, a activity `endStoppedRun`.
- Um run parado não tem linha de atenção, nem Try again, nem Dismiss: a Room mostra "Ana stopped Atlas." pelo evento (tela da #392). Emendado pela #1158: a linha da parada oferece Try again. `wait_for_run` lê o run parado como terminado sem resposta ("it was stopped").
- **Emenda do ADR-0037:** a tabela de desfechos ganha "Parado por uma pessoa" (`cancelled`, `stopped`: nada postado, nem o parcial) e "Retirado da fila" (`cancelled`, `removed_from_queue`: nunca trabalhou). O cancelamento do Temporal continua postando o parcial.
- **Emenda do ADR-0040:** o run parado ou retirado não tem Try again nem linha de falha; como o cancelado, não se repete. Revista pela #1158: ele se repete pela linha da parada, sem linha de falha.
- **Emenda do ADR-0069:** a aprovação `pending` de um run parado termina `cancelled`, e a `approved` sem execução começada termina `interrupted`.
- O que não está coberto: o sinal perdido de um run que aguarda aprovação só é reenviado quando alguém repete a parada (a cerca do banco cobre o post e o pedido, não a espera, que termina no prazo da aprovação); as telas são da #392.

## Como é conferido

- `apps/run-worker/src/workflows/stop.wf.test.ts`: parar durante a geração não posta nada (palavra-canário no texto do modelo falso, também fora dos logs) e termina `stopped` com quem parou e lista vazia; parar com aprovação pendente a cancela e aprovar depois dá `approval_not_pending`; parar durante a ação deixa a ação `executed`, a lista no evento e a geração não continua; parar um run aprovado que espera o lugar de volta não executa nada (`interrupted`); retirar da fila: o run nunca trabalha e o próximo pedido ao mesmo agent começa; parar quem espera outro run termina sem postar, e o outro segue.
- `packages/domain/src/modules/runs/stop-run.int.test.ts`: a retirada, a parada com reenvio e segunda parada, a cerca no post e no pedido, o cancelamento do pedido, a lista de ações, quem pode parar (Owner que só lê, fora da Room, suspenso, outro workspace), dois workspaces, run terminado e a corrida entre retirar e começar, com barreira na trava da Room.
- `packages/domain/src/modules/policy/can-stop-run.unit.test.ts`, `apps/api/src/routes/room-stop.routes.int.test.ts` (200, 202, 400, 403, 404, 409), `packages/contracts/src/rooms.unit.test.ts` e `packages/telemetry/src/stop-metrics.unit.test.ts`.
- As duas corridas da 1ª revisão do #514 têm barreiras em `resumeAfterDecision` e antes da escrita de `endRun`; uma terceira barreira em `executeAction` prova o CAS mesmo depois da checagem do workflow. O Linear falso não recebe a ação não iniciada; o fim sem resposta é `stopped` com `stoppedBy`.
- `apps/run-worker/src/workflows/replay.wf.test.ts`: o histórico `before-stop-effects/` preserva a ordem antiga após o sinal; os históricos de `before-stop/` repetem; o que recebeu o sinal antes repete sem agir sobre ele, e falha com `patched(...) || true`.

## Quando rever

Quando houver "Try again" de um run parado, desfazer ações, ou parada sem pessoa que precise dizer quem parou.

## Em linguagem simples

Qualquer membro ativo da Room pode parar um agent que está trabalhando ou tirar da fila um pedido que ainda não começou. Parado, nada da resposta aparece na Room, nem o pedaço já escrito. Se o agent estava fazendo algo em outra ferramenta, isso termina antes, para o registro ficar certo, e a Room mostra quem parou e o que já tinha sido feito. Um pedido de aprovação pendente desse agent deixa de valer.
