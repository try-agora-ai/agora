# ADR-0040: O run que falhou ou parou num limite mostra "couldn't respond", com uma frase por limite e Try again, que lança um run novo uma vez só, e o motivo técnico sai da Room

Status: proposta; emendada (ADR-0056, ADR-0071, #1157, #1158)
Data: 2026-10-17
Origem: #233 (decisões do fundador em 2026-10-17: a Room mostra "Atlas couldn't respond" com "Try again", sem expor o motivo técnico; e, depois da pesquisa sobre a Dust, o card de limite com uma frase curta por tipo de limite). Emenda o ADR-0036 e o ADR-0037.

## Contexto

Pela #20 e pelos ADR-0036 e ADR-0037, um run que falha ou que esbarra num limite não posta nada e deixa na Room uma linha com o motivo ("Atlas couldn't finish: it ran out of time · nothing was posted") e um Dismiss. O motivo ia também no evento `run.state_changed` (`reason`) e na lista `GET /rooms/:roomId/runs/attention`, que todo membro lê. O fundador decidiu que quem conversa não vê o motivo técnico, e que a linha oferece repetir o pedido. O run tem o id do próprio workflow e `REJECT_DUPLICATE` (ADR-0034), e só existe um run por mensagem e agent (índice único da #18).

## Decisão

- **Texto da linha.** Um run que termina `failed` ou `limit_reached`, qualquer que seja o limite (passos, tempo ativo ou custo), deixa a linha "<nome do agent> couldn't respond", em inglês, com Try again e Dismiss para quem pode. O run cancelado sem texto (#37) mantém "<nome do agent> was stopped before finishing · nothing was posted", só com Dismiss: alguém pediu para parar, e repetir contrariaria o pedido. O ícone de falha (`circle-alert`) vale para falha e limite; o de parada (`octagon-pause`), só para o cancelado.
- **Uma frase por limite.** Embaixo de "<agent> couldn't respond", o card de limite diz uma frase curta e não técnica, em inglês, por tipo de limite, no estilo da Dust que o fundador aprovou:

  | Limite (`run.outcome`) | Frase embaixo do título |
  | --- | --- |
  | Custo (`cost_limit`) | "This message used too many resources." |
  | Passos (`step_limit`) | "Too many steps, try narrowing down the question." |
  | Tempo ativo (`active_time_limit`) | "It took too long." |
  | Falha do provedor ou erro inesperado (`failed`, qualquer motivo) | nenhuma |

  A frase é texto da web, escolhido pelo limite; o servidor não manda texto.
- **Limite de custo.** A resposta cortada é descartada, como nos outros limites, e recebe o mesmo card, com a sua frase, e o mesmo Try again. Repetir custa outro teto inteiro, mas é uma pessoa que pede, run a run, e cada run tem o próprio teto.
- **Motivo fora da Room.** O `run.state_changed` de `failed` deixa de levar `reason`; continua levando `requestedBy`, que decide quem vê os botões. A lista de runs com linha também não o leva para o run que falhou. Os eventos de falha gravados antes guardam o `reason`, e não são reescritos (o log só cresce); o leitor do domínio o descarta, e nenhuma rota o devolve. O `limit_reached` continua levando `reason`, que só pode ser um dos três limites: é ele que escolhe a frase do card, e diz o mesmo que a frase, sem nada do provedor. O motivo fica em `run.outcome` (Manage → Runs, ADR-0038), na linha de log "run state changed" e no span da activity que terminou o run, como `agora.run.status` e `agora.run.outcome`. O cancelado continua dizendo o que deixou (`partial_posted`, `nothing_posted`): é o que decide se há linha, e não é motivo técnico.
- **Quem repete.** `canRetryRun`, no `policy`: quem pediu o run e os admins da Room, enquanto membros ativos dela, as mesmas pessoas do Dismiss. O Owner que só lê a Room não repete. A rota responde 404 a quem não vê a Room (ou a um run de outra Room), 403 a quem a vê e não pode repetir, e 409 `run_not_retryable` a um run que não falhou nem parou, cuja linha alguém já dispensou, ou cujo agent saiu da Room ou foi arquivado.
- **A rota.** `POST /rooms/:roomId/runs/:runId/retry`, sem corpo. Responde 201 com `{ runId }` a quem lançou o run novo, e 200 com o mesmo `runId` a todo clique depois, de qualquer pessoa.
- **O run novo.** `retryRun` grava, numa transação sob o lock da Room, um run `queued` para a mesma mensagem (`trigger_seq`) e o mesmo agent, com a versão atual do agent, pedido por quem clicou, com `run.retry_of` apontando o run repetido, e o `run.state_changed` queued com `retryOf`. Na mesma transação, o run repetido é marcado dispensado (`dismissed_at`, `dismissed_by` = quem clicou), e a linha some da lista de quem abrir a Room. Não se grava `run.dismissed`: o queued com `retryOf` chega a todos pelo SSE, e a web tira a linha do run que ele repete. O run novo é lançado pela fila do agent, como todo run (ADR-0034); se o lançamento falha, o varredor o relança com o mesmo `retryOf`. Um clique repetido de quem lançou a repetição relança o run ainda `queued`; o de outra pessoa fica para o varredor, que usa o papel de quem a lançou.
- **Um run só, quantos cliques houver.** O `event_id` do queued é `nameBasedUuid("run.retry:<run repetido>")`: todo clique, de qualquer pessoa, cai no mesmo evento e devolve o run que o primeiro lançou (ADR-0010, ADR-0030; o autor é o sistema). O banco garante o mesmo por um índice único em `run.retry_of`.
- **O espaço de ids do sistema é só do sistema.** Toda chave que o sistema deriva de um run (`nameBasedUuid`: queued, estados, repetição, resposta) é um UUID versão 8, e o `appendEvent` recusa, com `event_id_conflict` (409), um evento de pessoa com `eventId` versão 8, depois da permissão e antes de procurar o id. Sem isso, um membro que postasse uma mensagem com `eventId = nameBasedUuid("run.retry:<runId>")`, que ele consegue calcular, ocuparia a chave no log imutável, e o Try again autorizado daria 500 para sempre (achado da revisão independente do #235). A recusa fica no único escritor do log, e vale para todas as rotas que recebem `eventId` do cliente; o cliente gera UUID versão 4 (`crypto.randomUUID`) ou 7, e nada muda para ele. O índice único de (Room, mensagem, agent) passa a valer só para os runs de menção (`where retry_of is null`). A chave estrangeira `(workspace_id, retry_of) → run(workspace_id, id)` prende a repetição ao workspace do run repetido.
- **Repetir uma repetição.** Um run repetido que falha tem a própria linha e o próprio Try again; cada run é repetido no máximo uma vez, e a corrente fica no registro.
- **Registro e telemetria.** `GET /runs` leva `retryOf` e `retriedBy`; a tela Runs mostra "retry" na repetição e "tried again" no run repetido, com o id do outro ao passar o mouse, ao lado do motivo; o run do meio de uma corrente mostra os dois. O `RunRequest` leva `retryOf` opcional, e o interceptador de activity do Run Worker o põe no contexto do run: todo span aberto nas activities do run novo, os do Postgres e o do modelo inclusive, sai com `agora.run.retry_of`. As linhas de log "run created" (na API) e "run state changed" do run novo também levam `retryOf`. A barreira de saída só deixa sair um id de run nesse atributo, e só códigos em `agora.run.status` e `agora.run.outcome`.
- **O workflow não muda.** Ele só passa o pedido às activities; o campo novo do pedido é opcional, e os históricos gravados continuam repetindo (`replay.wf.test.ts`). Por isso não há `patched()`.

## Emenda (#1157): a falha de autenticação do Ágora com o provider ganha uma frase na Room

Decisão do orquestrador, por delegação do fundador em 2026-11-18, revisável na revisão conjunta do staging. Um run que falha antes de chegar ao provider, porque o Ágora não conseguiu ler, gravar, renovar ou derivar a credencial, ou porque o provider não está configurado, terminava `model_refused` e a tela culpava o modelo por uma falha nossa.

- **No registro.** O run guarda o motivo fechado em `run.model_failure_reason` (anulável, migration aditiva): um dos códigos de `AgentRuntimeFailureReason` (`credential_read`, `credential_store`, `oauth_refresh`, `oauth_auth`, `api_key_auth`, `not_configured`), lidos das frases fixas do runtime, nunca do que o provider disse (ADR-0014). O desfecho continua `model_refused`, e a telemetria por desfecho não muda; o motivo segue na linha de log "run state changed" (`modelFailureReason`). Runs anteriores ficam com o motivo vazio e se leem como antes.
- **Em Manage → Runs.** `GET /runs` leva `modelFailureReason`; a linha e o detalhe mostram "Agora could not authenticate with the model provider" no lugar de "model refused". Sem motivo, nada muda.
- **Na Room.** O `run.state_changed` de `failed` e `GET /rooms/:roomId/runs/attention` levam `cause: "provider_auth"` só nesse caso, nunca o código do runtime. Embaixo de "<agent> couldn't respond", a linha diz "Agora could not authenticate with the model provider.", como as frases de limite: texto da web, escolhido pelo código. As demais falhas continuam sem frase e sem motivo na Room.
- **Workflow.** A activity do turno do modelo põe o motivo nos `details` da falha; o workflow o lê e o passa ao `endRun`, que o confere contra a lista. Só muda o argumento de uma activity, e os históricos gravados continuam repetindo, sem `patched()`.

## Emenda (#1158): o run que uma pessoa parou também se repete

Pela emenda da #1158 ao ADR-0071, o run parado ou retirado da fila por uma pessoa oferece Try again na linha da parada, com o mesmo `retryRun`, o mesmo `canRetryRun` e a mesma rota; não ganha linha de atenção nem Dismiss, e não é marcado dispensado. O cancelado sem pessoa (`nothing_posted`) continua só com Dismiss. A alternativa rejeitada "Try again no cancelado sem texto" continua valendo para ele.

## Alternativas rejeitadas

- **O `eventId` do cliente como chave de idempotência, como no Dismiss:** dois clientes mandam ids diferentes e lançariam dois runs. A chave tem de vir do run repetido.
- **Apoiar a idempotência só no índice único de `run.retry_of`, com um `event_id` sorteado por clique:** fecharia o caso da repetição, mas deixaria aberto o mesmo bloqueio nos outros ids que o sistema deriva do run (o `done`, o `failed`, a resposta), que um membro também consegue calcular a partir do `runId` que lê no log. Recusar o espaço versão 8 no `appendEvent` fecha a classe inteira num lugar só, sem mudar contrato nem cliente; o índice único continua como a garantia do banco.
- **Recusar a versão 8 no schema de cada corpo em `packages/contracts`:** a mesma regra repetida em cada rota com `eventId`, e uma rota nova que esquecesse ficaria aberta; no `appendEvent` ela vale para todo escritor.
- **Reaproveitar a linha do run que falhou, voltando-a a `queued`:** o workflow tem o id do run e `REJECT_DUPLICATE`, e não rodaria de novo; e o registro da falha, que a página de Runs mostra, se perderia.
- **Gravar `run.dismissed` ao repetir:** diria a todos que alguém dispensou a linha, quando alguém pediu de novo; o queued com `retryOf` já tira a linha, e uma escrita a mais no log não muda nada.
- **Esconder o motivo só na tela, mantendo `reason` no evento:** todo membro, e todo cliente do log, continuaria recebendo o motivo; a decisão é que ele não vá para a Room.
- **O run novo pedido por quem fez a menção original:** quem age é quem clicou; lançar com o papel de outra pessoa pediria buscá-lo e agiria em nome de quem não pediu de novo.
- **Uma frase só, a mesma para todo limite, ou nenhuma:** o fundador aprovou uma por tipo, no estilo da Dust, porque cada uma diz à pessoa o que fazer de diferente (estreitar a pergunta, esperar, repetir).
- **Try again no cancelado sem texto:** alguém pediu para parar; mencionar o agent de novo continua possível.

## Consequências

- Emenda do ADR-0056 (#305): o run que esgota as refeituras porque as permissões da Room mudaram termina `failed` com `permissions_changed` e mostra a mesma linha "<agent> couldn't respond", sem frase, com Try again e Dismiss; o motivo fica fora da Room, como os demais.
- Migration `0016_run_retry`: coluna `retry_of` (anulável, sem reescrever a tabela), índice único `(workspace_id, id)` para a chave estrangeira, índice único em `retry_of` e o índice único de (Room, mensagem, agent) recriado como parcial, na mesma transação. Os runs anteriores ficam com `retry_of` vazio.
- Contrato: o `run.state_changed` de `failed` e a resposta de `GET /rooms/:roomId/runs/attention` para o run que falhou perdem `reason`; o de `limit_reached` fica como estava, com o limite; o queued ganha `retryOf` opcional; `GET /runs` ganha `retryOf` e `retriedBy`; há `RetryRunResponse` e o código de problema `run_not_retryable`. A web é o único cliente e sai no mesmo deploy.
- Os spans feitos no sandbox do Temporal (o do workflow e os `StartActivity:*`) e a local activity `runSettings`, que não recebe o pedido, saem sem `agora.run.retry_of`; levam `agora.run.id`, que liga ao resto do run.
- O desenho do pen.dev (`Conversation / Working line`, State=Stopped|Failed, #176) ainda mostra o texto antigo, sem Try again nem a frase do limite; a tela segue o texto e a ordem do Dismiss, põe a frase numa segunda linha, em cinza, embaixo do título, e o desenho vai para o pen.dev em seguida.
- Um evento de pessoa com `eventId` versão 8 passa a ser recusado. A web gera versão 4; um cliente de terceiros que gerasse versão 8 recebe 409 e manda outro id.
- Os dados de exemplo (`apps/api/src/sample-data.ts`), que gravavam as mensagens das pessoas com ids versão 8, passam a usar UUID versão 5 (SHA-1 sobre um namespace fixo), também derivado de onde vai a mensagem, e o seed continua idempotente. Um banco local semeado antes guarda os ids antigos: o seed seguinte manda de novo as três mensagens de cada Room de exemplo, uma vez. Para voltar ao log limpo, recrie o banco local.
- A tabela de desfechos do ADR-0037 passa a dizer o texto novo.

## Como é conferido

- `packages/domain/src/modules/runs/retry-run.int.test.ts`: o run novo para a mesma mensagem com a versão atual, `retry_of` e a linha que some; dez cliques simultâneos de quem pediu e de um admin lançam um run; a mensagem de um membro com `eventId = nameBasedUuid("run.retry:<runId>")` é recusada com `event_id_conflict`, e o Try again ainda lança o run; o clique depois do run começar devolve o mesmo e não lança; membro que não pediu e Owner que só lê recebem `cannot_retry_run`; outro workspace não encontra a Room; cancelado, `done`, linha dispensada e agent fora da Room recebem `run_not_retryable`.
- `packages/domain/src/modules/policy/can-retry-run.unit.test.ts`; `relaunch-runs.int.test.ts` (o varredor relança a repetição com `retryOf`).
- `packages/domain/src/modules/runs/run-state.int.test.ts`: falha sem motivo e limite só com o limite no log, lido pelo domínio e no que a tabela guarda; um evento antigo de falha com `reason` é lido sem ele.
- `apps/api/src/routes/room-runs.routes.int.test.ts`: 201 e 200 com o mesmo run, cinco cliques simultâneos, 403, 404 de outro workspace, 409; o queued com `retryOf` no log. `apps/api/src/routes/runs.routes.int.test.ts`: o motivo e o vínculo em `GET /runs`.
- `apps/run-worker/src/workflows/run-retry.wf.test.ts`: o run repetido depois de o provedor falhar posta uma vez, respondendo à mesma mensagem, mesmo lançado duas vezes.
- `apps/run-worker/src/telemetry.int.test.ts`: `agora.run.retry_of` nos spans do run novo (Postgres e modelo inclusive) e nos logs, e `agora.run.outcome` no span do fim do run que falhou. `packages/telemetry/src/safe-span-exporter.unit.test.ts`: só id de run e códigos saem.
- `apps/web/src/components/agora/room-run-attention.test.tsx`: o texto sem motivo, a frase de cada limite embaixo do título e nenhuma na falha, Try again e Dismiss só para quem pode, um pedido para dois cliques, a linha que volta se a API recusa, a repetição de outra pessoa que tira a linha, o cancelado sem Try again. `apps/web/src/screens/Manage.runs.test.tsx`: "retry" e "tried again", e os dois no run do meio de uma corrente A → B → C.

## Quando rever

Quando a pesquisa do corte por custo decidir o que acontece com a resposta que passa do teto; quando o painel Activity trouxer o Try again e o View; ou se a repetição automática, além das tentativas do Temporal, entrar no produto.

## Em linguagem simples

Quando um agent não consegue responder, a conversa mostra só "Atlas couldn't respond" e um botão "Try again", sem explicar o erro técnico. Se ele parou num limite, aparece embaixo uma frase curta que diz qual, em palavras simples ("It took too long."). Quem pediu, ou um admin da Room, clica e o agent tenta de novo a mesma pergunta; cliques repetidos, ou duas pessoas ao mesmo tempo, fazem uma tentativa só. O motivo do erro continua guardado para o Owner, na tela Runs, e para a monitoração, que também mostra qual tentativa repete qual.
