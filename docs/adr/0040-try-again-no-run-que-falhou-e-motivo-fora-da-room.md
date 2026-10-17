# ADR-0040: O run que falhou ou parou num limite mostra "couldn't respond" com Try again, que lança um run novo uma vez só, e o motivo técnico sai da Room

Status: proposta
Data: 2026-10-17
Origem: #233 (decisão do fundador em 2026-10-17: a Room mostra "Atlas couldn't respond" com "Try again", sem expor o motivo técnico). Emenda o ADR-0036 e o ADR-0037.

## Contexto

Pela #20 e pelos ADR-0036 e ADR-0037, um run que falha ou que esbarra num limite não posta nada e deixa na Room uma linha com o motivo ("Atlas couldn't finish: it ran out of time · nothing was posted") e um Dismiss. O motivo ia também no evento `run.state_changed` (`reason`) e na lista `GET /rooms/:roomId/runs/attention`, que todo membro lê. O fundador decidiu que quem conversa não vê o motivo técnico, e que a linha oferece repetir o pedido. O run tem o id do próprio workflow e `REJECT_DUPLICATE` (ADR-0034), e só existe um run por mensagem e agent (índice único da #18).

## Decisão

- **Texto da linha.** Um run que termina `failed` ou `limit_reached`, qualquer que seja o limite (passos, tempo ativo ou custo), deixa a linha "<nome do agent> couldn't respond", em inglês, com Try again e Dismiss para quem pode. O run cancelado sem texto (#37) mantém "<nome do agent> was stopped before finishing · nothing was posted", só com Dismiss: alguém pediu para parar, e repetir contrariaria o pedido. O ícone de falha (`circle-alert`) vale para falha e limite; o de parada (`octagon-pause`), só para o cancelado.
- **Limite de custo.** Recebe o mesmo texto e o mesmo Try again que os outros limites, até a pesquisa do corte por custo (fora da #233) decidir entre descartar a resposta e postar o parcial. Repetir custa outro teto inteiro, mas é uma pessoa que pede, run a run, e cada run tem o próprio teto.
- **Motivo fora da Room.** O `run.state_changed` de `failed` e de `limit_reached` deixa de levar `reason`; continua levando `requestedBy`, que decide quem vê os botões. A lista de runs com linha também não o leva. Os eventos gravados antes guardam o `reason`, e não são reescritos (o log só cresce); o leitor do domínio o descarta, e nenhuma rota o devolve. O motivo fica em `run.outcome` (Manage → Runs, ADR-0038), na linha de log "run state changed" e no span da activity que terminou o run, como `agora.run.status` e `agora.run.outcome`. O cancelado continua dizendo o que deixou (`partial_posted`, `nothing_posted`): é o que decide se há linha, e não é motivo técnico.
- **Quem repete.** `canRetryRun`, no `policy`: quem pediu o run e os admins da Room, enquanto membros ativos dela, as mesmas pessoas do Dismiss. O Owner que só lê a Room não repete. A rota responde 404 a quem não vê a Room (ou a um run de outra Room), 403 a quem a vê e não pode repetir, e 409 `run_not_retryable` a um run que não falhou nem parou, cuja linha alguém já dispensou, ou cujo agent saiu da Room ou foi arquivado.
- **A rota.** `POST /rooms/:roomId/runs/:runId/retry`, sem corpo. Responde 201 com `{ runId }` a quem lançou o run novo, e 200 com o mesmo `runId` a todo clique depois, de qualquer pessoa.
- **O run novo.** `retryRun` grava, numa transação sob o lock da Room, um run `queued` para a mesma mensagem (`trigger_seq`) e o mesmo agent, com a versão atual do agent, pedido por quem clicou, com `run.retry_of` apontando o run repetido, e o `run.state_changed` queued com `retryOf`. Na mesma transação, o run repetido é marcado dispensado (`dismissed_at`, `dismissed_by` = quem clicou), e a linha some da lista de quem abrir a Room. Não se grava `run.dismissed`: o queued com `retryOf` chega a todos pelo SSE, e a web tira a linha do run que ele repete. O run novo é lançado pela fila do agent, como todo run (ADR-0034); se o lançamento falha, o varredor o relança com o mesmo `retryOf`. Um clique repetido de quem lançou a repetição relança o run ainda `queued`; o de outra pessoa fica para o varredor, que usa o papel de quem a lançou.
- **Um run só, quantos cliques houver.** O `event_id` do queued é `nameBasedUuid("run.retry:<run repetido>")`: todo clique, de qualquer pessoa, cai no mesmo evento e devolve o run que o primeiro lançou (ADR-0010, ADR-0030; o autor é o sistema). O banco garante o mesmo por um índice único em `run.retry_of`. O índice único de (Room, mensagem, agent) passa a valer só para os runs de menção (`where retry_of is null`). A chave estrangeira `(workspace_id, retry_of) → run(workspace_id, id)` prende a repetição ao workspace do run repetido.
- **Repetir uma repetição.** Um run repetido que falha tem a própria linha e o próprio Try again; cada run é repetido no máximo uma vez, e a corrente fica no registro.
- **Registro e telemetria.** `GET /runs` leva `retryOf` e `retriedBy`; a tela Runs mostra "retry" na repetição e "tried again" no run repetido, com o id do outro ao passar o mouse, ao lado do motivo. O `RunRequest` leva `retryOf` opcional, e o interceptador de activity do Run Worker o põe no contexto do run: todo span aberto nas activities do run novo, os do Postgres e o do modelo inclusive, sai com `agora.run.retry_of`. As linhas de log "run created" (na API) e "run state changed" do run novo também levam `retryOf`. A barreira de saída só deixa sair um id de run nesse atributo, e só códigos em `agora.run.status` e `agora.run.outcome`.
- **O workflow não muda.** Ele só passa o pedido às activities; o campo novo do pedido é opcional, e os históricos gravados continuam repetindo (`replay.wf.test.ts`). Por isso não há `patched()`.

## Alternativas rejeitadas

- **O `eventId` do cliente como chave de idempotência, como no Dismiss:** dois clientes mandam ids diferentes e lançariam dois runs. A chave tem de vir do run repetido.
- **Reaproveitar a linha do run que falhou, voltando-a a `queued`:** o workflow tem o id do run e `REJECT_DUPLICATE`, e não rodaria de novo; e o registro da falha, que a página de Runs mostra, se perderia.
- **Gravar `run.dismissed` ao repetir:** diria a todos que alguém dispensou a linha, quando alguém pediu de novo; o queued com `retryOf` já tira a linha, e uma escrita a mais no log não muda nada.
- **Esconder o motivo só na tela, mantendo `reason` no evento:** todo membro, e todo cliente do log, continuaria recebendo o motivo; a decisão é que ele não vá para a Room.
- **O run novo pedido por quem fez a menção original:** quem age é quem clicou; lançar com o papel de outra pessoa pediria buscá-lo e agiria em nome de quem não pediu de novo.
- **Sem Try again no limite de custo até a pesquisa do corte:** possível, e fica para a decisão do fundador no pull request; adotar trocaria só a condição da web e do `retryRun`, sem mudar o resto.
- **Try again no cancelado sem texto:** alguém pediu para parar; mencionar o agent de novo continua possível.

## Consequências

- Migration `0016_run_retry`: coluna `retry_of` (anulável, sem reescrever a tabela), índice único `(workspace_id, id)` para a chave estrangeira, índice único em `retry_of` e o índice único de (Room, mensagem, agent) recriado como parcial, na mesma transação. Os runs anteriores ficam com `retry_of` vazio.
- Contrato: o `run.state_changed` de `failed` e `limit_reached` e a resposta de `GET /rooms/:roomId/runs/attention` perdem `reason`; o queued ganha `retryOf` opcional; `GET /runs` ganha `retryOf` e `retriedBy`; há `RetryRunResponse` e o código de problema `run_not_retryable`. A web é o único cliente e sai no mesmo deploy.
- Os spans feitos no sandbox do Temporal (o do workflow e os `StartActivity:*`) e a local activity `runSettings`, que não recebe o pedido, saem sem `agora.run.retry_of`; levam `agora.run.id`, que liga ao resto do run.
- O desenho do pen.dev (`Conversation / Working line`, State=Stopped|Failed, #176) ainda mostra o texto antigo, sem Try again; a tela segue o texto e a ordem do Dismiss, e o desenho vai para o pen.dev em seguida.
- A tabela de desfechos do ADR-0037 passa a dizer o texto novo.

## Como é conferido

- `packages/domain/src/modules/runs/retry-run.int.test.ts`: o run novo para a mesma mensagem com a versão atual, `retry_of` e a linha que some; dez cliques simultâneos de quem pediu e de um admin lançam um run; o clique depois do run começar devolve o mesmo e não lança; membro que não pediu e Owner que só lê recebem `cannot_retry_run`; outro workspace não encontra a Room; cancelado, `done`, linha dispensada e agent fora da Room recebem `run_not_retryable`.
- `packages/domain/src/modules/policy/can-retry-run.unit.test.ts`; `relaunch-runs.int.test.ts` (o varredor relança a repetição com `retryOf`).
- `packages/domain/src/modules/runs/run-state.int.test.ts`: falha e limite sem motivo no log, lido pelo domínio e no que a tabela guarda; um evento antigo com `reason` é lido sem ele.
- `apps/api/src/routes/room-runs.routes.int.test.ts`: 201 e 200 com o mesmo run, cinco cliques simultâneos, 403, 404 de outro workspace, 409; o queued com `retryOf` no log. `apps/api/src/routes/runs.routes.int.test.ts`: o motivo e o vínculo em `GET /runs`.
- `apps/run-worker/src/workflows/run-retry.wf.test.ts`: o run repetido depois de o provedor falhar posta uma vez, respondendo à mesma mensagem, mesmo lançado duas vezes.
- `apps/run-worker/src/telemetry.int.test.ts`: `agora.run.retry_of` nos spans do run novo (Postgres e modelo inclusive) e nos logs, e `agora.run.outcome` no span do fim do run que falhou. `packages/telemetry/src/safe-span-exporter.unit.test.ts`: só id de run e códigos saem.
- `apps/web/src/components/agora/room-run-attention.test.tsx`: o texto sem motivo, Try again e Dismiss só para quem pode, um pedido para dois cliques, a linha que volta se a API recusa, a repetição de outra pessoa que tira a linha, o cancelado sem Try again. `apps/web/src/screens/Manage.runs.test.tsx`: "retry" e "tried again".

## Quando rever

Quando a pesquisa do corte por custo decidir o que acontece com a resposta que passa do teto; quando o painel Activity trouxer o Try again e o View; ou se a repetição automática, além das tentativas do Temporal, entrar no produto.

## Em linguagem simples

Quando um agent não consegue responder, a conversa mostra só "Atlas couldn't respond" e um botão "Try again", sem explicar o erro técnico. Quem pediu, ou um admin da Room, clica e o agent tenta de novo a mesma pergunta; cliques repetidos, ou duas pessoas ao mesmo tempo, fazem uma tentativa só. O motivo do erro continua guardado para o Owner, na tela Runs, e para a monitoração, que também mostra qual tentativa repete qual.
