# ADR-0054: A suspensão e o retorno de um membro acontecem na transação do grant, sem outbox nem job, o stream da pessoa termina pelo próprio evento, e o run do suspenso continua

Status: proposta
Data: 2026-10-23
Origem: #304. Aplica o épico #3 ("Decisões já tomadas (2026-10-23)": P1, P5, P7, P8, P10, E4, E5 e E6), o ADR-0005, o ADR-0010, o ADR-0024, o ADR-0026 (ordem de travas) e o ADR-0053. Emenda o ADR-0035 e o ADR-0045.

## Contexto

Até aqui, retirar o grant de uma pessoa a uma Collection só marcava a linha e gravava `access.revoked`: a pessoa continuava ativa nas Rooms que pedem a Collection e lia tudo, inclusive pelo stream aberto (o vazamento D14 do épico 2). O épico 3 decide que ela fica suspensa nessas Rooms na hora, que o stream dela termina, que ela e o admin veem um aviso sem conteúdo (P5), que o run que ela pediu continua (E6) e que ela volta quando tiver acesso a todo o requisito de entrada daquela hora (P1). O ADR-0053 já calcula o requisito de entrada (`findEntryRequirement`) e o que falta a uma pessoa (`missingCollections`).

## Decisão

- **Status `suspended` em `room_member`**, com `suspended_at` preenchido exatamente quando o status é `suspended` (check), e o índice único de participação passa a valer para `active` e `suspended`: uma participação viva por pessoa. O papel fica na linha: o admin suspenso volta admin (P8), e enquanto isso a Room pode ficar sem admin ativo.
- **Na mesma transação do grant, sem outbox nem job (E4).** `revokeAccess` e `grantAccess` travam, nesta ordem: a linha do workspace `FOR SHARE`, as Rooms afetadas `FOR UPDATE` em ordem de id, a Collection `FOR UPDATE`. As Rooms afetadas são as em que a pessoa está ativa (retirada) ou suspensa (concessão) e cujo requisito de entrada inclui a Collection; são lidas antes das travas e de novo depois da trava da Collection. Se apareceu uma Room nova no meio (um vínculo ou a entrada da pessoa que terminou antes), a transação termina sem gravar nada e recomeça, até 5 vezes; a sexta falha alto. Em cada Room travada, a pessoa ativa a quem falta alguma Collection do requisito é suspensa com `member.suspended`, e a suspensa a quem não falta nenhuma volta com `member.reinstated`, pelo `appendEventIn` na mesma transação. O aviso no Valkey sai depois do commit.
- **Os eventos** levam `{ userId, name, collections: [{ collectionId, name }] }`: na suspensão, o que falta à pessoa; no retorno, a Collection cujo grant a devolveu. O nome da Collection é lido mesmo se ela já foi removida da Library (ela continua no requisito, ADR-0053). O autor é quem mudou o acesso, ou o sistema na reconciliação.
- **Leitura e políticas.** `findRoomWithMembership` e `findMembership` passam a ler a linha suspensa, com o status; as outras leituras de membros continuam só com `active`. Todas as políticas de membro exigem `active`; o suspenso não lê a Room (404 em abrir, página, citações e arquivo citado), não é mencionado, não é candidato a nada e não recebe `room.mentioned`. `canJoin` o trata como já na Room. Remover um suspenso é permitido, e um admin suspenso não conta como o último admin ativo.
- **Corte do stream pelo próprio evento (E5).** O `followRoom` confere a pertença na mesma foto da página que lê; como a suspensão é gravada com o `member.suspended`, a foto que já não lê a Room é a que tem o evento, e o stream termina antes dele, com `room.ended` e o motivo novo `suspended`. Um evento novo na Room, inclusive o próprio `member.suspended`, dispara essa leitura.
- **O run do suspenso continua (E6).** `runMayAnswer` decide por `canRunAnswerFor`, que aceita quem pediu estando ativo ou suspenso (e o Owner que lê a Room); o removido continua parando o run. O suspenso não recebe a resposta, porque não lê a Room.
- **Lista do Work.** As Rooms em que a pessoa está suspensa vêm em `GET /rooms` com `access: "suspended"` e só o id e o nome; as demais, com `access: "member"`. A marca "No access" na tela é da #310; até lá a web deixa essas Rooms fora da lista.
- **Reconciliação.** `bun run --filter @agora/api reconcile:room-access` percorre cada workspace, com o contexto do primeiro Owner, e, Room por Room, na mesma ordem de travas (workspace, Room, Collections do requisito `FOR SHARE`), suspende pelo mesmo caminho os membros ativos a quem falta acesso, como o sistema. É idempotente e diz quantos suspendeu.
- **Observabilidade (ADR-0014).** Os contadores `agora.room.member.suspended` e `agora.room.member.reinstated`, sem atributo; uma linha de log por suspensão e retorno, com ids (Room, pessoa, Collections, workspace, `seq`); o fim do stream com `reason: suspended`.

## Alternativas rejeitadas

- **Outbox com um job que suspende depois do commit:** a pessoa leria a Room entre a retirada e o job, que é o vazamento que o épico fecha; e seria mais uma peça para cair.
- **Travar a Collection antes das Rooms:** inverte a ordem do ADR-0026, que o vínculo (#301) segue (Room, depois Collection), e abre um deadlock entre a retirada e o vínculo.
- **Travar todas as Rooms da pessoa, sem filtrar pelo requisito:** mais simples, mas segura Rooms que nada têm com a Collection durante a retirada; o filtro só tira da trava quem não seria suspenso.
- **Apagar ou marcar `removed` a participação:** a pessoa perderia o papel e o lugar, e o retorno viraria uma entrada nova; a suspensão precisa voltar como estava (P8).
- **Cortar o stream por um sinal à parte no Valkey:** o Valkey pode perder a mensagem, e a decisão já está na foto da página; o evento basta.
- **Parar o run do suspenso:** o run age com as permissões da Room, não com as de quem pediu (#3, "Regras que valem aqui").

## Consequências

- Mais fácil: o retorno é automático na concessão, inclusive para quem entrou suspenso na General (P7, #303); a #306 (Owner rebaixado) usa o mesmo `applyRoomAccess`.
- Mais difícil: a retirada e a concessão leem o requisito de entrada de cada Room da pessoa antes e depois das travas; com muitas Rooms, a transação cresce com elas.
- A corrida entre a retirada e a entrada da pessoa numa Room só fica fechada nos dois sentidos quando a entrada conferir o requisito (`canJoin`, #303): a entrada que termina enquanto a retirada espera já é coberta aqui; a que começa depois da retirada é da #303.
- Proibido: mudar `room_member.status` para `suspended` ou de volta fora de `changeMemberAccessIn`; suspender ou devolver fora da transação do grant ou da reconciliação; decidir o run do suspenso fora de `canRunAnswerFor`.

## Como é conferido

- `modules/library/suspension.int.test.ts`: a retirada que suspende em toda Room que pede a Collection e em nenhuma outra; os 404; a menção recusada sem `room.mentioned`; o retorno só onde o requisito está inteiro (P1); o último admin (P8); a General (P7); o run do suspenso; o stream que termina com `suspended` sem o evento nem a palavra-canário seguinte; as corridas com barreira (retirada × vínculo, retirada × entrada, duas retiradas); a remoção de um suspenso; dois workspaces.
- `modules/library/reconcile-room-access.int.test.ts`: o D14 suspenso e a segunda execução sem nada; dois workspaces.
- `modules/policy/*.unit.test.ts`: o status `suspended` em cada política de membro, e `can-run-answer-for.unit.test.ts`.
- `apps/api/src/routes/room-suspension.routes.int.test.ts`: o `room.ended` com `suspended` pela API, o `member.suspended` no stream do admin, a lista com `access` e o retorno.

## Quando rever

Quando a retirada de um grant aparecer no tempo de resposta por causa do número de Rooms da pessoa, ou quando a #303 levar a conferência do requisito à entrada.

## Em linguagem simples

Quando o Owner tira o acesso de alguém a uma Collection, essa pessoa fica suspensa, na mesma hora, em toda Room que precisa daquela Collection: ela deixa de ver a Room, a conversa aberta dela é fechada antes de mostrar o aviso, e os outros veem a linha "fulano perdeu o acesso e está suspenso". Quando o acesso volta, ela volta para as Rooms em que agora tem tudo o que precisa. O que ela pediu a um agent antes de ser suspensa continua e é respondido na Room, mas ela não vê a resposta. Um comando arruma os dados antigos em que alguém ficou numa Room sem acesso.
