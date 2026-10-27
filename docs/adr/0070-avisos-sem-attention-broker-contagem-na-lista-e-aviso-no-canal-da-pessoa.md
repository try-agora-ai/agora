# ADR-0070: Os avisos de aprovação pendente e de conclusão saem sem um Attention Broker: a lista de Rooms conta as aprovações pendentes, o canal da pessoa leva `room.attention` sem conteúdo, e a resposta ou a falha de um run conta como menção a quem pediu

Status: proposta
Data: 2026-10-26
Origem: #388. Aplica o épico #4 ("Decisões já tomadas (2026-10-25)": P12 e E10).

## Contexto

O épico #4 pede "notificações de aprovação pendente e de conclusão". O modelo de arquitetura tem um Attention Broker com prioridade, deduplicação, expiração e orçamento por pessoa, que nada na demonstração pede. A menção a uma pessoa (#17) já chega a ela pelo canal da pessoa no Valkey (`room.mentioned`) e marca a Room com "@" na lista, calculada do Postgres. Um membro suspenso não recebe nada da Room, nem por aviso (#304).

## Decisão

- **Sem serviço nem módulo de Attention (E10).** O Attention Broker do modelo vira duas leituras e um aviso, nos módulos que já são donos dos dados.
- **`pendingApprovals` em `GET /rooms`**, para membro ativo: quantas aprovações da Room estão `pending`, contadas da tabela `approval`. O caso de uso é `listRoomsWithApprovals`, do módulo `runs`, dono da tabela, que compõe a lista do `rooms` (`listRooms`): o `rooms` não lê `runs`, que já o importa. A participação e a contagem são lidas numa transação `REPEATABLE READ`, somente de leitura: uma suspensão concorrente não pode combinar a participação antiga com atividade posterior à perda de acesso. A Room em que a pessoa está suspensa continua só com o nome, sem contagem. A contagem é do estado, não do prazo: uma aprovação vencida que o temporizador do run ainda não expirou conta até ele a expirar, e o aviso sai então. Um índice parcial, `approval_pending_room_idx (workspace_id, room_id) WHERE status = 'pending'` (migration `0036_approval_pending_room.sql`), atende a leitura a cada abertura do Work.
- **`room.attention` no canal da pessoa**, sem `seq` e sem conteúdo: `{ roomId, kind: "approvals" }`. Sai depois do commit, a cada membro ativo da Room, no pedido (`requestApproval`), na decisão (`decideApproval`) e na expiração (`expireApproval`), uma vez por evento novo (um reenvio não avisa). O SSE (`GET /realtime`) o entrega a quem tem a conexão aberta, como o `room.mentioned`, qualquer que seja a Room que a aba acompanha; o cliente lê a lista de novo. Perder um aviso não perde nada: a lista recalcula do Postgres.
- **A conclusão é uma menção a quem pediu.** A resposta de um run (`message.posted` do agent, inclusive a parcial de um run cancelado) e a linha da falha ou do limite (`run.state_changed` com `failed` ou `limit_reached`) contam como menção de quem pediu o run: a marca "@" na lista (mesma consulta da menção, a partir do `last_read_seq`) e o `room.mentioned`, depois do commit, só se a pessoa ainda for membro ativo. A resposta passa a gravar `requestedBy` no payload (o evento só cresce; as respostas de antes não marcam ninguém); a linha da falha já o tinha (#20). A expiração de uma aprovação é coberta pela conclusão, porque o run segue e termina.
- **Telemetria (E13):** `agora.attention.sent` por `agora.attention.kind` (`approval`, uma por pessoa avisada; `run_end`, uma por run que terminou com linha para quem pediu), sem atributo de workspace, Room nem pessoa. A API conta a decisão; o Run Worker, o pedido, a expiração e a conclusão.

## Alternativas rejeitadas

- **O Attention Broker do modelo, com prioridade, deduplicação e orçamento por pessoa:** mais um serviço e um caminho de entrega a provar sem conteúdo, para o que a demonstração não pede.
- **Email ou push:** fora da v1 (P12); mais um caminho para provar que o suspenso não recebe.
- **A contagem calculada do log da Room** (`approval.requested` sem decisão): a tabela já tem o estado de cada aprovação, e o `cancelled` da #387 não precisaria de evento novo para sair da conta.
- **A contagem no `rooms`, lendo `approval`:** ciclo entre módulos (`runs` importa `rooms`).
- **A marca "@" da conclusão pelo autor da mensagem que pediu o run:** o "Try again" de outra pessoa (#233) é pedido dela, e a marca iria a quem escreveu a mensagem.
- **`room.attention` com a contagem:** um número lido depois do commit pode chegar fora de ordem; o sinal só manda ler de novo.
- **Contar `run_end` só quando o aviso é publicado, passando o resultado por todo fim de run:** mudaria a forma do `Ended` em todos os chamadores; a conta sai do fim novo (`resent: false`) com linha para quem pediu, e um aviso a quem foi suspenso no meio é contado sem ter sido mandado.

## Consequências

- `packages/contracts`: `pendingApprovals` (default 0, para uma API de antes) no item de membro de `RoomListResponse`, e o evento `RealtimeAttention`. A web ainda não os mostra: as telas são da #391.
- O canal da pessoa leva dois formatos: o da menção (`{ roomId, seq }`) e o de atenção (`{ roomId, attention }`); cada seguidor ignora o outro.
- Cada aviso de atenção lê os membros ativos da Room depois do commit: um membro suspenso entre o commit e a leitura não é avisado, e um que volta nesse intervalo é.

## Como é conferido

- `packages/domain/src/modules/runs/approval-notices.int.test.ts`: todo membro ativo ouve o pedido e a decisão, e a expiração; o suspenso, o membro de outra Room e outro workspace não ouvem nada, e nada do que trafega no canal leva a palavra-canário dos argumentos; a lista conta 1 enquanto espera e 0 depois da decisão, para cada membro ativo, e nada para o suspenso nem para outro workspace; uma barreira depois da participação suspende a pessoa e cria uma aprovação antes da contagem, que continua no snapshot anterior. Repetir a decisão não publica outro aviso no canal de nenhum membro ativo, conferido depois de uma sentinela na mesma assinatura.
- `packages/domain/src/modules/runs/run-end-mentions.int.test.ts`: quem pediu ouve `room.mentioned` e tem a marca "@" na resposta, na falha e no limite; os outros membros, não; quem pediu e foi suspenso, e outro workspace, não ouvem nada. Repetir a falha ou o limite não publica outro aviso, conferido no canal da pessoa depois de uma sentinela na mesma assinatura.
- `apps/api/src/routes/room-notices.routes.int.test.ts`: `GET /rooms` com `pendingApprovals` 1 e depois 0 para os membros ativos, só o nome para o suspenso; o SSE do membro ativo recebe `room.attention` sem conteúdo no pedido e na decisão, e o do suspenso não recebe nada.
- `packages/telemetry/src/attention-metrics.unit.test.ts` e `apps/run-worker/src/telemetry.int.test.ts`: a contagem por tipo, sem mais nada, saindo do Run Worker e da API.

## Quando rever

Quando um aviso precisar sair do produto (email, push), ter prioridade ou orçamento por pessoa, ou quando a lista de Rooms passar a ser lida com frequência que a contagem por Room pese: aí entra o Attention Broker do modelo.

## Em linguagem simples

Quando um agent pede aprovação numa Room, todo membro ativo vê a Room marcada na lista, e a marca chega na hora, sem mostrar o que foi pedido. Quando a resposta (ou a falha) do agent aparece, quem pediu recebe o mesmo aviso de uma menção. Quem está suspenso não recebe nada.
