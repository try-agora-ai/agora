# ADR-0053: A versão das permissões da Room é uma coluna da Room, sem cache no Valkey, e o requisito de entrada é calculado na hora, sob a trava da Room

Status: proposta; emendada (ADR-0082: a ampliação vem do agent que entra ou muda de conhecimento, e o P9 conta por agent)
Data: 2026-10-23
Origem: #301. Aplica o épico #3 ("Decisões já tomadas (2026-10-23)": P1, P9, P10, E1, E2 e E3), o ADR-0010, o ADR-0026 (ordem de travas), o ADR-0030, o ADR-0045 e o ADR-0047, que esta decisão emenda.

## Contexto

As permissões da Room são o conjunto de Collections dela, declarado pelo admin, e o épico 3 precisa de uma versão desse conjunto: o gate (#305) vai comparar a versão com que o run começou com a vigente no post. O modelo previa guardar o conjunto permitido de cada versão em cache no Valkey, com repovoamento no miss. O épico também fecha o vazamento aceito no épico 2 (D14): um membro sem grant continuava na Room e lia as respostas que usavam a Collection. Ampliar as permissões passa a exigir que todo membro ativo leia a Collection nova (P1: o suspenso não conta), e a entrada (#303) e a suspensão (#304) precisam saber o que uma pessoa tem de acessar para estar na Room, inclusive as Collections que saíram depois de um agent ter respondido com elas (P9). O ADR-0047 já previa a versão e o bloqueio "no mesmo `change`, sob a mesma trava".

## Decisão

- **Versão na linha da Room.** A coluna `room.permissions_version` (inteira, começa em 0) é incrementada no passo `change` do `appendEvent` do `collection.added` e do `collection.removed`, sob a trava da Room, depois da busca pelo `event_id`: o reenvio do mesmo evento devolve o evento gravado e não incrementa. O `collection.added` e o `collection.removed` passam a levar a versão nova no payload (`permissionsVersion`), por adição: os eventos de antes não a têm, e o contrato a aceita ausente. Entradas, saídas e perdas de acesso não mudam a versão.
- **Sem cache no Valkey.** Quem precisa da versão ou do conjunto de Collections lê do Postgres, pela chave da Room. O G0 (#305) faz a mesma leitura.
- **Requisito de entrada calculado na hora**, sem tabela materializada, por `findEntryRequirement` em `library`: as Collections vinculadas agora (`room_collection`) mais as desvinculadas que tiveram um `message.posted` de agent entre o `collection.added` e o `collection.removed` seguinte da mesma Collection (P9). O intervalo vem do log da Room, por uma consulta de `rooms` (`findCollectionsAnsweredWith`), já que `library` importa `rooms` e nunca o contrário (ADR-0047). A função recebe `tx`, roda dentro da transação que trava a Room e lê os grants da pessoa com `FOR SHARE`. Ela mesma confere quem pergunta, por `canSeeEntryRequirement` em `policy`: o admin ativo da Room lê o requisito de qualquer pessoa, e quem lê a Room, só o seu; os demais, inclusive quem não lê a Room perguntando por si, recebem `room_not_found`, como numa Room que não existe.
- **Decisão no `policy`, em funções puras que negam por padrão.** `missingCollections(pessoa, exigidas)`: nenhuma para o Owner, pelo papel; para o member, as sem grant ativo; todas para quem saiu do workspace. `canChangeRoomPermissions({ adicionadas }, { membros ativos })` recusa com a lista dos membros a quem falta alguma. `canLinkCollection` passa a exigir `canChangeRoomPermissions` depois de conferir o admin e a Collection, e uma Collection que a pessoa não vê, ou que não existe, continua recusada como inexistente antes de qualquer coisa sobre os membros.
- **Fatos sob as travas.** No vínculo, os membros ativos, o papel de cada um e os grants deles à Collection são lidos no `authorize`, depois das travas do workspace (`FOR SHARE`), da Room (`FOR UPDATE`) e da Collection (`FOR SHARE`), com os grants em `FOR SHARE`. A retirada de um grant trava a Collection em `FOR UPDATE` antes: ou ela termina antes e o vínculo a vê, ou espera o vínculo terminar.
- **Recusa como `Result`.** `members_without_access` com `userIds` (ids internos no domínio, públicos `user_…` na API), 409, com a lista como membro de extensão do problem, como o `roomCount` do `collection_in_use`. Quem não lê a Room continua recebendo 404 antes. O código `missing_access` da entrada fica para a #303, que o cria.
- **Observabilidade (ADR-0014).** O contador `agora.library.room_collection.change` ganha o resultado `members_without_access`, e a linha de log da recusa leva `missingCount`, sem ids nem nomes de quem falta.

## Emenda (#303): a entrada bloqueada e o pedido de acesso

Data: 2026-10-23. Aplica P6, P7, E2 e E3 do épico #3; o ADR continua `proposta` até o aceite do fundador.

- **`canJoin` recebe o requisito de entrada e o que a pessoa lê** (`access`, os `CollectionAccessFacts` de `missingCollections`) e recusa com `missing_access` e as Collections que faltam, depois de conferir o workspace e se a pessoa já está na Room. Uma participação suspensa conta como estar na Room (`already_a_member`). Toda entrada passa por ele: adicionar, "Join Room" e o aceite do convite na Room padrão; a criação da Room e do workspace e o Owner que fica com a Room de quem saiu passam um requisito vazio, porque a Room é nova ou o Owner lê toda Collection pelo papel.
- **`rooms` recebe o requisito por parâmetro.** Os casos de uso de entrada moram em `rooms`, e o requisito é de `library`, que importa `rooms` (ADR-0047). `rooms` declara a porta interna `EntryAccess` (`hold`, sob a trava da Room, com os grants em `FOR SHARE`; `missingForEach`, para a lista de candidatos; `name`, para nomear as Collections), e `library` a implementa em `entryAccess`, no mesmo arquivo de `findEntryRequirement`, que passa a usar o mesmo cálculo. `addRoomMember`, `joinRoom`, `listRoomCandidates` e `acceptInviteIntoDefaultRoom` a recebem como último parâmetro, obrigatório: esquecer é erro de compilação, e a rota e os testes passam a implementação real.
- **Recusa `missing_access`**, 409, com as Collections (`collections`: id público e nome) como membro de extensão do problem: a tela diz o nome de quem não entrou e do que falta. Nada é gravado. A lista de candidatos traz `missingCollections` de cada pessoa, lida sem trava.
- **Room padrão (P7).** No aceite do convite, quem não lê o requisito da General entra nela e é suspenso na mesma transação, sob a mesma trava da Room: o aceite grava `member.added` e, em seguida, suspende a pessoa pela mesma suspensão da #304 (`changeMemberAccessIn`, ADR-0054), com `member.suspended` (autor: a própria pessoa; payload: pessoa, nome e as Collections que faltam) e a linha de log da suspensão. A concessão do que falta a devolve, como a qualquer suspenso. O aceite nunca falha por isso. Uma participação por pessoa, ativa ou suspensa, e a saída do workspace marca `removed` também a suspensa. O status, a coluna, o índice e os eventos são os da #304 (migration `0025`); este ADR só acrescenta o `access.requested` e a migration `0027`.
- **Pedido de acesso (P6).** `POST /rooms/:roomId/access-requests` (`userId`, `eventId`), caso de uso `requestAccess` em `library`. Só o admin ativo da Room (`canRequestAccess`); o member recebe 403, e quem não lê a Room, 404. Sob a trava da Room, lê o requisito e o que falta à pessoa (`nothing_to_request` quando nada falta; `person_not_found` fora do workspace) e grava `access.requested` no `audit_entry`, uma linha por Collection, com `room_id`, `collection_id`, `subject_id` e a coluna nova `event_id`. Depois do commit, um email a cada Owner pela porta `Mailer` (tipo `access_request`), com o admin, a pessoa, a Room e o link do Access de cada Collection, sem nenhuma mensagem da Room. O reenvio do mesmo `eventId` acha o pedido sob a trava e não manda email; a chave única (`workspace_id`, `event_id`, `collection_id`) recusa a segunda gravação. O mesmo `eventId` para outra pessoa ou Room é `event_id_conflict`.
- **Observabilidade (ADR-0014).** A linha "room join refused" (fonte do contador de entradas recusadas por motivo) ganha o motivo `missing_access`. O contador `agora.room.access_request.count`, por resultado (`ok`, `resent` ou o código da recusa), e a linha "access requested" com ids e contagens; nunca nomes, emails ou texto.

Alternativas rejeitadas nesta emenda:

- **Mover os casos de uso de entrada para `library`:** a regra "toda entrada passa por `canJoin`" é conferida em `rooms` (`every-entry-through-can-join.unit.test.ts`), e a escrita do membro é de `rooms`; mover espalharia a entrada por dois módulos.
- **O requisito em `Deps`:** `Deps` carrega infraestrutura e portas de terceiros; uma função do domínio ali seria montada em cada app e em cada teste, e um `Deps` montado sem ela passaria em silêncio.
- **Tabela própria de pedidos:** P6 não quer fila; o log de auditoria já registra quem pediu o quê, e a chave única dá a idempotência.
- **Recusar a entrada no aceite do convite:** P7 manda o aceite nunca falhar.

## Alternativas rejeitadas

- **Cache do conjunto permitido no Valkey, por versão:** mais uma peça para cair e testar, com repovoamento no miss, sem ganho medido; a leitura no Postgres é uma consulta curta pela chave da Room.
- **Tabela `room_requirement` mantida a cada vínculo:** duas fontes da mesma verdade, que podem divergir; o log e `room_collection` já dizem tudo.
- **Toda Collection que já esteve na Room conta para sempre:** mais simples e mais restritiva, mas prende a Room a uma Collection adicionada por engano e tirada sem uso (P9).
- **Só as Collections citadas contam:** mais frouxa; o agent pode usar um trecho sem citá-lo (P9).
- **Os suspensos contam ao ampliar:** um suspenso esquecido travaria a Room para sempre (P1).
- **403 sem a lista:** a tela não teria o que mostrar no passo 2 da demonstração do épico.
- **Gravar `seq` do vínculo e do desvínculo em `room_collection`:** evitaria ler o log, mas pede outra migration e repete no vínculo o que o log já registra.

## Consequências

- Mais fácil: o gate (#305) lê a versão de uma coluna; a entrada (#303) e a suspensão (#304) usam `findEntryRequirement` e `missingCollections` sem uma regra nova.
- Mais difícil: o requisito de entrada lê o log da Room a cada chamada; numa Room com muitos vínculos e desvínculos, a consulta cresce com eles (a busca usa o índice por `room_id` e `seq`).
- Uma Collection desvinculada depois de uma resposta e depois removida da Library continua no requisito de entrada: só o Owner a lê, e um member nunca mais entra na Room. A #303 decide como mostrar isso.
- Os dados do épico 2 podem ter Rooms com um membro ativo sem grant a uma Collection vinculada; nada aqui os corrige. A reconciliação é da #304 (E4).
- O vínculo seguido da retirada do grant de um membro, nessa ordem, deixa o membro ativo sem grant até a #304 suspendê-lo na mesma transação da retirada.
- Proibido: mudar `room.permissions_version` fora do `change` de `collection.added` e `collection.removed`; decidir a ampliação fora de `canChangeRoomPermissions`; calcular o requisito de entrada fora de `library/entry-requirement.ts` (`findEntryRequirement` e `entryAccess`); pôr uma pessoa numa Room sem o `canJoin` com o requisito (#303); pôr o conjunto permitido em cache.

## Como é conferido

- `modules/policy/missing-collections.unit.test.ts`, `can-change-room-permissions.unit.test.ts` (com a propriedade "depois de uma ampliação aceita, nenhum membro ativo fica sem acesso", sobre todas as combinações de papel e grant de dois membros) `can-link-collection.unit.test.ts` e `can-see-entry-requirement.unit.test.ts`.
- `modules/library/room-permissions.int.test.ts`: o caso D14 recusado sem gravar nada; a versão em cada evento, sem incremento no reenvio e na recusa; o Owner sem grant e o membro que saiu não impedem; a retirada do grant durante o vínculo, com barreira, nas duas travas; o requisito de entrada com as duas Collections do P9, e a desvinculada depois só de mensagens de pessoas, que não conta; quem lê o requisito e o `room_not_found` dos demais; dois workspaces; a linha de log da recusa.
- `apps/api/src/routes/room-collections.routes.int.test.ts`: 409 `members_without_access` com `userIds`, 404 para outro workspace, e o contrato.

- `modules/policy/can-join.unit.test.ts` (com a propriedade "depois de uma entrada aceita, a pessoa lê todo o requisito", sobre papel e grants) e `can-request-access.unit.test.ts`; `modules/library/room-entry.int.test.ts` (recusa sem gravar, P9, "Join Room" do Owner, candidatos, aceite do convite suspenso e ativo, saída do workspace do suspenso) e `request-access.int.test.ts` (emails sem a palavra-canário, auditoria, reenvio, corrida com barreira na trava, 403, 404, dois workspaces); `apps/api/src/routes/room-access.routes.int.test.ts` (409 `missing_access`, candidatos, pedido 201/200/403/404/409, o contrato e a palavra-canário fora das linhas de log com o `LogMailer`) (#303).

## Quando rever

Quando a leitura do Postgres no G0 aparecer no tempo dos runs, ou quando o requisito de entrada precisar ser lido fora da transação da Room (por exemplo, numa lista de Rooms).

## Em linguagem simples

Cada Room passa a ter um contador que sobe toda vez que o admin adiciona ou tira uma Collection; os agents vão usá-lo para saber se a Room mudou enquanto escreviam. O admin só consegue adicionar uma Collection se todas as pessoas da Room já tiverem acesso a ela; se não, o sistema diz quem falta. E o sistema sabe dizer ao admin da Room, para qualquer pessoa, e a quem já está nela, sobre si, o que é preciso acessar para estar na Room, contando também as Collections que já saíram mas foram usadas por um agent enquanto estavam lá. Nada disso fica guardado à parte: é calculado na hora, a partir do que já está no banco.
