# ADR-0119: "Waiting on you" é lido do que o produto já guarda, sem tabela nem Attention Broker

Status: proposta
Data: 2026-11-13
Origem: launch pack aprovado pelo fundador em 2026-11-13. Segue o ADR-0070 (sem Attention Broker).

## Decisão

- `GET /waiting` (caso de uso `listWaitingOnYou`, no módulo `runs`, que já lê `rooms`) junta quatro grupos, só das Rooms e conversas em que a pessoa é membro ativo, no workspace dela:
  - **Approvals**: aprovações `pending` de runs de outra pessoa que `canDecideApproval` deixa a pessoa decidir, a que vence primeiro no topo.
  - **Agents waiting on you**: aprovações `pending` (de escrita ou de conta) de runs que a pessoa pediu.
  - **Mentions**: mensagens que a mencionam, escritas por outro.
  - **Finished runs**: resposta, falha ou limite de um run que ela pediu.
- Menções e runs terminados são "não lidos" depois do `last_read_seq` da pessoa na Room (a mesma regra do "@" da lista, #17 e ADR-0070), e continuam listados como lidos por 7 dias.
- **Resolve sozinho**: aprovação decidida ou expirada sai; menção e run terminado viram lidos quando a pessoa lê a Room (`markRoomRead`). Nada é gravado para isso.
- O selo da navegação é `unread`: aprovações, agents esperando, e menções e runs não lidos. A web lê de novo a cada `room.mentioned` e `room.attention` do canal da pessoa.
- O nome na interface é "Waiting on you", não "Inbox" (o glossário desaconselha "Inbox" como sinônimo de Work).

## Alternativas rejeitadas

- **Tabela de notificações com estado lido/não lido por item**: mais um estado a manter coerente com a aprovação e com o `last_read_seq`; o launch não pede marcar um item sozinho.

## Como é conferido

`packages/domain/src/modules/runs/waiting-on-you.int.test.ts` (outro workspace, outra Room, decisão que tira o item, leitura que marca a menção como lida) e `apps/api/src/routes/attention.routes.int.test.ts`.
