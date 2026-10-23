# ADR-0054: A suspensão e o retorno de um membro acontecem na transação do grant, sem outbox nem job, o stream da pessoa termina pelo próprio evento, e o run do suspenso continua

Status: proposta
Data: 2026-10-23
Origem: #304. Aplica o épico #3 ("Decisões já tomadas (2026-10-23)": P1, P5, P7, P8, P10, E4, E5 e E6), o ADR-0005, o ADR-0010, o ADR-0024, o ADR-0026 (ordem de travas) e o ADR-0053. Emenda o ADR-0035 e o ADR-0045.

## Contexto

Até aqui, retirar o grant de uma pessoa a uma Collection só marcava a linha e gravava `access.revoked`: a pessoa continuava ativa nas Rooms que pedem a Collection e lia tudo, inclusive pelo stream aberto (o vazamento D14 do épico 2). O épico 3 decide que ela fica suspensa nessas Rooms na hora, que o stream dela termina, que ela e o admin veem um aviso sem conteúdo (P5), que o run que ela pediu continua (E6) e que ela volta quando tiver acesso a todo o requisito de entrada daquela hora (P1). O ADR-0053 já calcula o requisito de entrada (`findEntryRequirement`) e o que falta a uma pessoa (`missingCollections`).

## Decisão

- **Status `suspended` em `room_member`**, com `suspended_at` preenchido exatamente quando o status é `suspended` (check), e o índice único de participação passa a valer para `active` e `suspended`: uma participação viva por pessoa. O papel fica na linha: o admin suspenso volta admin (P8), e enquanto isso a Room pode ficar sem admin ativo.
- **Na mesma transação do grant, sem outbox nem job (E4).** `revokeAccess` e `grantAccess` travam, nesta ordem: a linha do workspace `FOR SHARE`, as Rooms afetadas `FOR UPDATE` em ordem de id, a Collection `FOR UPDATE` e, por último, todos os grants ativos da pessoa no workspace `FOR UPDATE` em ordem de id, antes de alterar qualquer um deles. Sem essa última trava, duas retiradas da mesma pessoa em Collections de Rooms diferentes alteravam cada uma o seu grant e depois esperavam pelo da outra ao ler o que falta à pessoa (`FOR SHARE`), e uma caía em `40P01`. Os grants vêm depois das Rooms e da Collection, e não antes, porque o vínculo (#301), a leitura do requisito de entrada e a reconciliação seguram os grants `FOR SHARE` já com a Room travada: grants antes das Rooms abriria o ciclo com eles. **Toda trava em grant, de leitura ou de mudança, é tomada em ordem de id, por uma função só (`lockGrants`, em `grants.repo.ts`)**: o `FOR UPDATE` dos grants da pessoa na concessão e na retirada, e o `FOR SHARE` do vínculo (os grants da Collection), da leitura do requisito de entrada e da reconciliação (os grants da pessoa). Com uma ordem só, quem trava grants de leitura e quem os trava para mudar se encontram no primeiro grant que os dois querem, em vez de cada um segurar um que o outro espera. Sem ela, a leitura do requisito sob a trava da Room seguia a ordem da tabela, e uma concessão da mesma pessoa a uma Collection que aquela Room não pede, que não trava a Room, segurava o grant de id menor enquanto a leitura segurava um de id maior: os dois esperavam um pelo outro, e um caía em `40P01`. As Rooms afetadas são as em que a pessoa está ativa (retirada) ou suspensa (concessão) e cujo requisito de entrada inclui a Collection; são lidas antes das travas e de novo depois da trava da Collection. Se apareceu uma Room nova no meio (um vínculo ou a entrada da pessoa que terminou antes), a transação termina sem gravar nada e recomeça, até 5 vezes; a sexta falha alto. Em cada Room travada, a pessoa ativa a quem falta alguma Collection do requisito é suspensa com `member.suspended`, e a suspensa a quem não falta nenhuma volta com `member.reinstated`, pelo `appendEventIn` na mesma transação. O aviso no Valkey sai depois do commit.
- **Os eventos** levam `{ userId, name, collections: [{ collectionId, name }] }`: na suspensão, o que falta à pessoa; no retorno, a Collection cujo grant a devolveu. O nome da Collection é lido mesmo se ela já foi removida da Library (ela continua no requisito, ADR-0053). O autor é quem mudou o acesso, ou o sistema na reconciliação.
- **Leitura e políticas.** `findRoomWithMembership` e `findMembership` passam a ler a linha suspensa, com o status; as outras leituras de membros continuam só com `active`. Todas as políticas de membro exigem `active`; o suspenso não lê a Room (404 em abrir, página, citações e arquivo citado), não é mencionado, não é candidato a nada e não recebe `room.mentioned`. `canJoin` o trata como já na Room. Remover um suspenso é permitido, e um admin suspenso não conta como o último admin ativo.
- **Corte do stream pelo próprio evento (E5).** O `member.suspended` da própria pessoa, achado na página lida, encerra o stream naquele ponto, qualquer que seja o status dela agora: entrega-se o que vem antes dele e o stream termina com `room.ended` e o motivo novo `suspended`, sem o evento nem nada depois dele. Isso vale também quando um `member.reinstated` veio depois na mesma página, porque a entrega pode ter ficado parada enquanto a suspensão e o retorno foram gravados, e o que se escreveu no meio não pode chegar a ela. Além disso, o `followRoom` confere a pertença na mesma foto da página; se a pessoa já não lê a Room, o stream termina antes de qualquer evento (`suspended` quando a linha está suspensa, `not_a_member` nos outros casos). Um evento novo na Room, inclusive o próprio `member.suspended`, dispara essa leitura.
- **O run do suspenso continua (E6).** `runMayAnswer` decide por `canRunAnswerFor`, que aceita quem pediu estando ativo ou suspenso (e o Owner que lê a Room); o removido continua parando o run. O suspenso não recebe a resposta, porque não lê a Room.
- **Lista do Work.** As Rooms em que a pessoa está suspensa vêm em `GET /rooms` com `access: "suspended"` e só o id e o nome; as demais, com `access: "member"`. A marca "No access" na tela é da #310; até lá a web deixa essas Rooms fora da lista.
- **Reconciliação.** `bun run --filter @agora/api reconcile:room-access` percorre cada workspace, com o contexto do primeiro Owner, e, Room por Room, na mesma ordem de travas (workspace, Room, Collections do requisito `FOR SHARE`), suspende pelo mesmo caminho os membros ativos a quem falta acesso, como o sistema. É idempotente e diz quantos suspendeu.
- **Observabilidade (ADR-0014).** Os contadores `agora.room.member.suspended` e `agora.room.member.reinstated`, sem atributo; uma linha de log por suspensão e retorno, com ids (Room, pessoa, Collections, workspace, `seq`); o fim do stream com `reason: suspended`.

## Alternativas rejeitadas

- **Outbox com um job que suspende depois do commit:** a pessoa leria a Room entre a retirada e o job, que é o vazamento que o épico fecha; e seria mais uma peça para cair.
- **Travar a Collection antes das Rooms:** inverte a ordem do ADR-0026, que o vínculo (#301) segue (Room, depois Collection), e abre um deadlock entre a retirada e o vínculo.
- **Travar todas as Rooms da pessoa, sem filtrar pelo requisito:** mais simples, mas segura Rooms que nada têm com a Collection durante a retirada; o filtro só tira da trava quem não seria suspenso.
- **Apagar ou marcar `removed` a participação:** a pessoa perderia o papel e o lugar, e o retorno viraria uma entrada nova; a suspensão precisa voltar como estava (P8).
- **Na leitura do requisito sob a trava da Room, tomar antes uma trava da pessoa no workspace:** fecharia o ciclo com a concessão, mas acrescentaria uma trava nova à ordem do ADR-0026, que o vínculo (os grants de várias pessoas de uma Collection) também teria de tomar, uma por pessoa; a ordem por id dos próprios grants resolve com o que já se trava.
- **Travar os grants da pessoa antes das Rooms:** abre o ciclo com o vínculo e a leitura do requisito, que travam a Room e depois seguram os grants.
- **Decidir o fim do stream só pelo status atual:** uma suspensão seguida de retorno antes da leitura da página passaria, com tudo o que foi escrito no meio.
- **Cortar o stream por um sinal à parte no Valkey:** o Valkey pode perder a mensagem, e a decisão já está na foto da página; o evento basta.
- **Parar o run do suspenso:** o run age com as permissões da Room, não com as de quem pediu (#3, "Regras que valem aqui").

## Consequências

- Mais fácil: o retorno é automático na concessão, inclusive para quem entrou suspenso na General (P7, #303); a #306 (Owner rebaixado) usa o mesmo `applyRoomAccess`.
- Mais difícil: a retirada e a concessão leem o requisito de entrada de cada Room da pessoa antes e depois das travas; com muitas Rooms, a transação cresce com elas.
- A corrida entre a retirada e a entrada da pessoa numa Room só fica fechada nos dois sentidos quando a entrada conferir o requisito (`canJoin`, #303): a entrada que termina enquanto a retirada espera já é coberta aqui; a que começa depois da retirada é da #303.
- Proibido: mudar `room_member.status` para `suspended` ou de volta fora de `changeMemberAccessIn`; suspender ou devolver fora da transação do grant ou da reconciliação; decidir o run do suspenso fora de `canRunAnswerFor`.

## Como é conferido

- `modules/library/suspension.int.test.ts`: a retirada que suspende em toda Room que pede a Collection e em nenhuma outra; os 404; a menção recusada sem `room.mentioned`; o retorno só onde o requisito está inteiro (P1); o último admin (P8); a General (P7); o run do suspenso; o stream que termina com `suspended` sem o evento nem a palavra-canário seguinte, inclusive com a entrega parada durante a suspensão e o retorno; as corridas com barreira (retirada × vínculo, retirada × entrada, duas retiradas, duas retiradas em Collections de Rooms diferentes com a mudança de um terceiro grant da pessoa no meio, e a leitura do requisito sob a trava da Room com uma concessão a uma Collection não vinculada, os grants da pessoa na tabela em ordem inversa à dos ids; todas sem `40P01`); a remoção de um suspenso; dois workspaces.
- `modules/library/reconcile-room-access.int.test.ts`: o D14 suspenso e a segunda execução sem nada; dois workspaces.
- `modules/policy/*.unit.test.ts`: o status `suspended` em cada política de membro, e `can-run-answer-for.unit.test.ts`.
- `apps/api/src/routes/room-suspension.routes.int.test.ts`: o `room.ended` com `suspended` pela API, o `member.suspended` no stream do admin, a lista com `access` e o retorno.

## Quando rever

Quando a retirada de um grant aparecer no tempo de resposta por causa do número de Rooms da pessoa, ou quando a #303 levar a conferência do requisito à entrada.

## Em linguagem simples

Quando o Owner tira o acesso de alguém a uma Collection, essa pessoa fica suspensa, na mesma hora, em toda Room que precisa daquela Collection: ela deixa de ver a Room, a conversa aberta dela é fechada antes de mostrar o aviso, e os outros veem a linha "fulano perdeu o acesso e está suspenso". Quando o acesso volta, ela volta para as Rooms em que agora tem tudo o que precisa. O que ela pediu a um agent antes de ser suspensa continua e é respondido na Room, mas ela não vê a resposta. Um comando arruma os dados antigos em que alguém ficou numa Room sem acesso.
