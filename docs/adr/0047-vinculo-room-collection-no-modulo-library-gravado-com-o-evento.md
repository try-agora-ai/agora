# ADR-0047: O vínculo entre Room e Collection é uma tabela do módulo `library`, gravada na transação do evento da Room, e remover uma Collection vinculada é recusado

Status: proposta; emendada (ADR-0053; ADR-0082: o vínculo pelo admin sai, e a Room pede as Collections dos agents)
Data: 2026-10-19
Origem: #248. Aplica o épico #2 ("Decisões já tomadas": o admin da Room só vincula Collections a que tem grant; vazamento aceito até o épico 3), o ADR-0010, o ADR-0026 (ordem de travas), o ADR-0030 e o ADR-0045.

## Contexto

O admin da Room declara as Collections que a Room usa, e só elas vão alimentar a busca do agent ali. O modelo põe as Collections vinculadas no log da Room (Room Engine), como os membros e os agents. O ADR-0045 deixou `library` importando `rooms` (a auditoria é de `rooms`), nunca o contrário, e o Biome barra ciclo de import. Vincular precisa de três fatos ao mesmo tempo: o papel na Room, o grant à Collection e a Collection ativa; e a remoção de uma Collection precisa contar as Rooms que a usam sem que um vínculo novo entre no meio.

## Decisão

- **Tabela `room_collection` no módulo `library`** (Room, Collection, quem vinculou, `status` `active`/`removed`, quem desvinculou e quando), com chaves estrangeiras compostas com o workspace para a Room, a Collection e as pessoas, e índice único parcial "enquanto ativo" em (Room, Collection). Desvincular marca a linha (ADR-0024); vincular de novo insere outra.
- **Os casos de uso ficam em `library`** (`linkCollection`, `unlinkCollection`, `listRoomCollections`, `listLinkableCollections`) e escrevem pelo `appendEvent` de `rooms`, com o vínculo gravado no passo `change`, na mesma transação do evento. `rooms` só ganha os tipos `collection.added` e `collection.removed` (payload `collectionId` e `name`), sem importar `library`.
- **Ordem de travas (ADR-0026):** vincular segura a linha do workspace em `FOR SHARE` (o papel como está agora), depois a da Room (`FOR UPDATE`, do `appendEvent`) e por fim a da Collection em `FOR SHARE`. A remoção da Collection segura o workspace em `FOR SHARE` e a Collection em `FOR UPDATE`, conta os vínculos ativos e nunca trava Room. Assim, ou a remoção termina antes e o vínculo é recusado (`collection_not_found`), ou o vínculo termina antes e a remoção o conta. Dois vínculos da mesma Collection em Rooms diferentes não esperam um pelo outro. Desvincular segura a Room e depois a Collection em `FOR SHARE`. O nome que o `collection.added` e o `collection.removed` gravam é lido da linha da Collection já travada, então uma renomeação que termina durante a espera entra no evento.
- **Permissão no `policy`:** `canLinkCollection` (admin ativo da Room que vê a Collection pelo `canSeeCollection`: o Owner pelo papel, o member por grant ativo; ser Owner não basta sem ser admin da Room) e `canManageRoomCollections` (admin ativo), que vale para a lista do que pode ser vinculado e para desvincular. Desvincular não pede grant: o admin que perdeu o acesso ainda tira da Room uma Collection que alimenta o agent dela.
- **ADR-0030:** a permissão inteira, grant incluído, roda no `authorize`, sob as travas e antes da busca pelo `event_id`, então um reenvio só devolve o evento a quem ainda pode vincular. Vincular com `event_id` novo uma Collection já vinculada é `collection_already_in_room` (409 `already_a_member`, como o agent já na Room).
- **Remover Collection vinculada** devolve `collection_in_use` com `roomCount` (409, membro de extensão do problem, como o `mention`). Quem não vê a Collection continua recebendo 404 antes dessa conta (ADR-0045).
- **Observabilidade (ADR-0014):** uma linha de log por vínculo, desvínculo e recusa, com Room, Collection e autor (ids, sem o nome da Collection), e o contador `agora.library.room_collection.change` por mudança e resultado (`ok`, `resent` ou o código da recusa), sem Room, Collection nem workspace como atributo.

## Alternativas rejeitadas

- **Tabela e casos de uso em `rooms`:** `rooms` precisaria ler grants e Collections de `library`, que já importa `rooms`: ciclo de import.
- **Um módulo novo `room-library`:** separaria quatro casos de uso de um repositório que os grants e a remoção da Collection também leem; o ciclo continuaria entre ele e `library` (a remoção conta os vínculos).
- **Travar a Collection em `FOR UPDATE` ao vincular:** funcionaria, mas faria todos os vínculos da mesma Collection se enfileirarem, sem ganho.
- **Exigir grant também para desvincular:** o admin que perdeu o acesso não conseguiria tirar a Collection da Room, e só o Owner resolveria.
- **Apagar os vínculos ao remover a Collection, em vez de recusar:** contra a decisão do épico (#2), e o agent perderia o conteúdo sem que a Room visse a linha.

## Consequências

- Mais fácil: a busca (#250) e o épico 3 leem as Collections da Room de um repositório só, ao lado dos grants.
- Mais difícil: quem procura o vínculo no Room Engine do modelo acha o código em `modules/library`.
- O épico 3 (versão das permissões da Room) acrescenta a versão e o bloqueio de entrada no mesmo `change`, sob a mesma trava.
- Proibido: gravar ou marcar `room_collection` fora da transação do `collection.*`; ler o nome do evento antes da trava da Collection; remover Collection sem contar os vínculos sob a trava dela; decidir o vínculo fora de `canLinkCollection` e `canManageRoomCollections`.

## Como é conferido

- `modules/policy/can-link-collection.unit.test.ts` e `can-manage-room-collections.unit.test.ts`.
- `modules/library/room-collections.int.test.ts`: vínculo com o evento e a lista; recusas sem gravar nada; o Owner só onde é admin; reenvio do mesmo `event_id`, inclusive cinco ao mesmo tempo; desvínculo; 404 para quem não lê a Room e para outro workspace; remoção recusada com `roomCount` e liberada depois; vínculo que espera uma remoção em andamento, com barreira; vínculo e remoção simultâneos; a lista do que pode ser vinculado.
- `apps/api/src/routes/room-collections.routes.int.test.ts` (evento pelo SSE, 201/200, 403, 404, 409 `collection_in_use` com `roomCount`); `packages/telemetry/src/room-collection-metrics.unit.test.ts`; `apps/web/src/components/agora/room-collections-line.test.tsx`.

## Quando rever

Quando o épico 3 der versão às permissões da Room, ou quando a busca precisar das Collections da Room num serviço separado.

## Em linguagem simples

O admin de uma Room escolhe quais Collections a Room usa, entre as que ele mesmo pode ver; todo mundo na Room vê uma linha dizendo quem adicionou ou removeu cada uma. Enquanto uma Room usa uma Collection, o Owner não consegue apagá-la: o sistema diz em quantas Rooms ela está, e ela precisa sair delas antes. Não tem custo relevante; o vínculo mora, no código, junto das Collections, e não junto das Rooms.
