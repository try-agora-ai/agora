# ADR-0104: Mudar o público de uma Collection exige impacto explícito e trava o workspace

Status: proposta (#910); regra de produto aceita pelo fundador em 2026-11-06
Data: 2026-11-07
Origem: #910, decisão do fundador de 2026-11-06 na issue.
Emenda: ADR-0101 no item "Público imutável nesta fatia"; as demais garantias permanecem.

## Contexto

O ADR-0101 deixou o público fixo na criação porque a troca é um escritor concorrente capaz de suspender ou devolver muita gente. O fundador decidiu como a troca funciona: ao restringir, a confirmação mostra quem perde a leitura, as Rooms e os agents afetados, e o Owner ou quem cuida marca quem continua lendo; o Owner e quem cuida ficam sempre. Ninguém perde acesso sem aparecer nessa tela. Abrir uma restrita libera todos, sem grants artificiais. Continua a regra do ADR-0082: numa Room, o agent só usa o que todos os membros podem ler.

Hoje entrada em Room, grant, vínculo e edição de agent leem o público com `findOpenCollectionIds`, sem travar a linha da Collection, porque ele não mudava.

## Decisão

- O Owner ou um maintainer da Collection (`canMaintainCollection`) muda o público por `PUT /collections/:collectionId/audience`. Quem não a vê recebe 404; quem só lê recebe 403.
- **Restringir.** `GET /collections/:collectionId/audience-impact` lista as pessoas ativas que só leem porque ela é aberta (sem grant e sem papel de Owner, decidido por `canSeeCollection` com público restrito), com as Rooms que exigem a Collection onde cada uma está ativa (nome só das Rooms em que quem age é membro ativo; as demais por número, #17; conversas pessoais, mantidas ou apagadas, nem contadas, como em "Used by") e os agents que a conhecem. O pedido leva `keepUserIds` e `removeUserIds`. Sob os locks, o servidor recalcula a lista; se alguém nela não estiver em nenhuma das duas, recusa com 409 `audience_impact_changed`, sem escrever nada. Quem fica ganha grant `reader` com `access.granted`; quem sai recebe `access.revoked` na auditoria e `member.suspended` em cada Room que exige a Collection, como um revoke.
- **Abrir.** Ninguém ganha grant. Quem estava suspenso só por faltar a Collection volta (`member.reinstated`), e os agents suspensos que esperavam por ela voltam pelo mesmo caminho do grant (ADR-0082, #757). Quem entra depois lê por `canSeeCollection`.
- **Uma transação, na ordem do ADR-0026/0054/0091.** Primeiro a linha do workspace `FOR NO KEY UPDATE`, o mesmo lock da troca de papel e da remoção de membro. Todo escritor de acesso (entrada, grant, revoke, vínculo, edição, entrada e retorno de agent) toma essa linha `FOR SHARE` antes de qualquer outra, então nenhum deles lê o público enquanto ele muda. Depois, todas as Rooms do workspace, por id, como na reconciliação de acesso (#304): o desvínculo de uma Collection toma a Room e depois a Collection sem passar pelo workspace, e a troca escreve suspensões e retornos nas Rooms depois de segurar a Collection; sem as Rooms antes, os dois se travam (40P01). Em seguida a Collection `FOR UPDATE`, com as Collections dos agents suspensos `FOR SHARE`, por id; por fim os grants, por id.
- Logs só com ids e contagens; o grant criado para quem fica conta na métrica de grants ativos, e suspensões e retornos nas métricas de membros já existentes.

## Alternativas rejeitadas

- **Travar só as Rooms que exigem a Collection, com releitura e nova tentativa, como o revoke.** A entrada de uma pessoa numa Room que exige a Collection não trava a Collection e lê o público sem lock; seria preciso mudar todos os leitores. A linha do workspace já ordena todos eles.
- **Restringir sem confirmar a lista.** Alguém que entrasse no workspace entre a prévia e a confirmação perderia a leitura sem aparecer na tela, contra a decisão do fundador.
- **Suspender o agent em vez das pessoas.** Divergiria do revoke de hoje, que suspende a pessoa que perde a leitura; o agent continua respondendo só com o que todos os membros ativos leem.
- **Criar grants para todos ao restringir.** Seria um grant artificial; quem fica é escolhido explicitamente.

## Consequências

Áreas mudam o público sem pedir ao Owner, e quem perde a leitura é sempre mostrado antes. A troca bloqueia, durante a transação, as outras mudanças de acesso do mesmo workspace e as escritas em suas Rooms; ela é rara e percorre as Rooms do workspace uma vez. A prévia não trava nada e pode ficar velha; a recusa 409 faz a web lê-la de novo.

## Como é conferido

`change-collection-audience.int.test.ts`: restringir com e sem pessoas mantidas, Owner e maintainer mantidos, suspensão nas Rooms, Room não vista só contada, recusa por impacto não confirmado, leitor recusado, dois workspaces, abrir sem grants com retorno de membro e de agent, corrida com edição de agent, entrada e grant nas duas ordens (sem vazamento nem deadlock) e com o desvínculo da Collection numa Room onde alguém perde acesso (sem as Rooms travadas antes, deadlock). Essas corridas passam também sem o lock exclusivo do workspace, porque o `FOR SHARE` do papel e o lock das Rooms já as ordenam. O lock exclusivo existe para o caso que nenhum teste cobre: uma Room criada, ou uma Collection vinculada, depois de `listRoomIdsOfWorkspace` escaparia do lock das Rooms; `createRoom` e `linkCollection` tomam o workspace `FOR SHARE` e por isso esperam a troca. `collections.routes.int.test.ts` confere contrato, métricas, 403, 404 e 409; `origin-check.int.test.ts`, o inventário. `collection-page.test.tsx` e `collection-presentation.unit.test.ts` conferem a tela de impacto, a recusa e a abertura.

## Quando rever

Se a percorrida das Rooms do workspace pesar sob o lock, ou se surgirem grupos ou uma entidade acima das Collections.

## Em linguagem simples

Quem cuida de uma Collection pode abri-la para a empresa inteira ou fechá-la. Ao fechar, vê antes quem deixa de ler e em que Rooms, e marca quem continua. Ninguém perde acesso sem ter aparecido nessa lista. Enquanto a troca acontece, as outras mudanças de acesso daquele workspace esperam um instante, para nada vazar.
