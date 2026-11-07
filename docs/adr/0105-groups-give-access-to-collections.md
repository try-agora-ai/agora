# ADR-0105: Grupos dão acesso a Collections por grants derivados, travados logo depois do workspace

Status: proposta
Data: 2026-11-07
Origem: #951 (épico #947, fatia 5), regra do fundador de 2026-11-07 ("grupos servem só para Collections").
Emenda: ADR-0054, ADR-0091 e ADR-0101 no que segue; suas demais garantias permanecem.

## Contexto

Até aqui o acesso a uma Collection restrita é dado pessoa a pessoa (ADR-0101). A #951 pede grupos: um Owner nomeia um conjunto de pessoas e dá a ele leitura ou o papel de quem cuida de uma Collection; entrar no grupo concede, sair retira, com a mesma suspensão e o mesmo retorno nas Rooms (ADR-0054) e na mesma ordem de travas. Grupos não entram em Rooms nem em outras permissões.

Os grants são lidos e travados em muitos caminhos: entrada na Room, vínculo, requisito de entrada, busca, citações, retorno de agents e reconciliação, todos por `grants.repo.ts` e pela ordem por id de `lockGrants`. Ensinar cada um a ler também grupos e participações criaria leituras novas, e travas novas, em todos eles.

## Decisão

- **Tabelas novas** no módulo `library`: `workspace_group` (nome único entre os ativos do workspace, sem distinguir maiúsculas; removido por marca, ADR-0024), `workspace_group_member` (uma participação ativa por pessoa e grupo) e `collection_group_grant` (um grant ativo por grupo e Collection, `reader` ou `maintainer`).
- **O acesso continua em `collection_grant`.** Cada pessoa de um grupo com grant ganha uma linha derivada, com `group_id` do grupo e o papel do grant do grupo. Toda leitura e toda trava que já existem passam a valer para o grupo sem caminho novo. Uma pessoa tem no máximo uma linha própria (`group_id` nulo) e uma por grupo para cada Collection, por dois índices únicos parciais: retirar uma não tira a outra. Quem cuida é quem tem alguma linha `maintainer`. A lista de Access por pessoa mostra só as linhas próprias; a de grupos, os grants dos grupos. As contagens de pessoas com acesso contam pessoas distintas.
- **A linha do grupo entra na ordem de travas, logo depois do workspace.** Todo caminho de grupo (renomear, remover, pôr e tirar pessoas, conceder, mudar o papel e retirar o grant do grupo) toma, nesta ordem: o workspace `FOR SHARE`, o grupo `FOR UPDATE`, as Rooms afetadas por id, as Collections por id (as alteradas `FOR UPDATE`, as que os agents à espera conhecem `FOR SHARE`), os grants das pessoas do grupo e dos outros membros das Rooms por id numa passagem, com `FOR UPDATE` só nas linhas que a mudança reescreve (as derivadas do grupo nas Collections alteradas) e `FOR SHARE` em todas as outras, inclusive as demais das pessoas do grupo (emenda o ADR-0091, ver abaixo), relê as Rooms e recomeça se apareceu uma nova (ADR-0054). Nenhum outro caminho toma a linha do grupo, então ela não fecha ciclo com quem já segura Rooms, Collections ou grants. Sem ela, quem entra no grupo enquanto o grupo recebe um grant leria a lista de grants sem o novo e o grant leria a lista de pessoas sem a nova, e a pessoa ficaria sem a linha derivada; no sentido contrário, quem sai ficaria com ela.
- **Muitos destinatários, e não um (emenda o ADR-0091).** O ADR-0091 toma em escrita todos os grants de um destinatário só. Um grupo tem muitas pessoas, e tomar todos os grants delas em escrita fecharia o ciclo que o ADR-0091 proíbe com a edição de agent por uma delas, que segura os próprios grants `FOR SHARE` antes de ler os dos outros. Por isso a passagem só toma em escrita as linhas que reescreve; uma linha nova não precisa de trava, porque a do grupo e a da Collection já põem em série quem a escreve. Duas mudanças da mesma pessoa continuam se encontrando no primeiro id que as duas querem, sem promoção de modo.
- **Uma transação, várias pessoas e Collections.** `changeGroupAccess` faz para um conjunto de pares (pessoa, Collection) o que `withRoomsRequiring` faz para um par, e chama o mesmo `applyRoomAccess`, Room a Room, depois das escritas. No retorno, `member.reinstated` nomeia a primeira Collection do grupo que a Room pede, como o grant por pessoa nomeia a sua; a suspensão nomeia tudo o que falta à pessoa. A concessão também devolve agents suspensos (ADR-0082); a retirada não, como a retirada por pessoa: ela suspende primeiro, e um agent que só esperava por quem foi suspenso voltaria por uma retirada. Cada linha derivada criada ou retirada grava `access.granted` ou `access.revoked` da pessoa na mesma transação; mudar o papel grava `access.granted`, como no ADR-0101.
- **Quem decide.** Criar, renomear, remover e mudar quem está no grupo: `canManageGroups`, o Owner ou o Manager (ADR-0107, #952). Conceder, mudar o papel e retirar o grant de um grupo numa Collection: `canMaintainCollection`, como o grant por pessoa; quem não vê a Collection recebe 404, quem só lê recebe 403. A decisão sobre a Collection é tomada sob a trava dela, antes de qualquer escrita.
- **Quem sai do workspace continua no grupo**, sem acesso (o papel nulo já nega tudo), como continua com os grants próprios (ADR-0024); só se põe no grupo quem é do workspace. Um grant dado ao grupo depois que a pessoa saiu não a alcança, nem gera entrada de auditoria para ela, como o grant por pessoa a recusa; ela também não conta entre as pessoas do grupo. Se voltar, o Owner a tira e a põe de novo para receber esses grants.
- **Métrica de grants ativos.** `countActiveGrants`, que alimenta o log de `grantAccess`/`revokeAccess`, conta só os grants dados à pessoa, como a métrica `agora.library.grant.active`, que só se move nesses caminhos; as linhas derivadas ficam fora das duas.
- **Remoção do grupo.** Marca o grupo e revoga as linhas derivadas dele, com auditoria. Os grants do próprio grupo e as participações ficam como estavam, sob um grupo removido, que nada lê de novo (ADR-0024).
- **Prévia da remoção.** `previewGroupRemoval` lê, sem travas, quem do workspace deixaria de ler cada Collection do grupo (sem linha própria, sem outro grupo, sem público aberto e sem ser Owner) e em quantas Rooms seria suspenso. A remoção decide de novo sob as travas.

## Alternativas rejeitadas

- **Ler grupos na hora de decidir o acesso (sem linhas derivadas):** cada leitor de grants (entrada, vínculo, requisito, busca, retorno de agents, reconciliação) precisaria ler e travar participações e grants de grupo, numa ordem nova a provar em cada corrida já coberta pelo ADR-0054 e pelo ADR-0091.
- **Uma linha de `collection_grant` por pessoa e Collection, sem saber a origem:** sair do grupo apagaria um grant dado à pessoa, ou um grant próprio retirado tiraria o do grupo.
- **Travar o grupo depois das Rooms:** as pessoas e as Collections do grupo, que decidem quais Rooms travar, mudariam entre a leitura e a trava.
- **Travar o workspace `FOR NO KEY UPDATE` nos caminhos de grupo:** poria em série toda entrada, vínculo e mudança de grant do workspace com cada mudança de grupo, sem relação entre elas.

## Consequências

Mais fácil: todos os leitores de acesso valem para grupos sem mudança, e a ordem de travas só ganhou um passo que só os caminhos de grupo tomam. Mais difícil: um grupo grande com muitas Collections cresce a transação (uma linha derivada e uma entrada de auditoria por pessoa e Collection, e as Rooms de todos). Proibido: escrever linha derivada fora de `changeGroupAccess`, mudar uma linha própria por um caminho de grupo, ou tomar a linha do grupo depois de Rooms, Collections ou grants.

## Como é conferido

A #951 entra em três pull requests: o primeiro traz o banco, a política e o cadastro dos grupos (criar, renomear, listar; `groups.int.test.ts`, `groups.repo.unit.test.ts`, `can-manage-people.unit.test.ts`, `schema-migrations.unit.test.ts`); o segundo, a mudança de acesso abaixo; o terceiro, contratos e rotas. `groups.int.test.ts`: entrar e sair do grupo concede e retira, com `member.reinstated` e `member.suspended`; grant próprio e do grupo independentes; papel de quem cuida pelo grupo; prévia e remoção; só o Owner e o Manager gerenciam; nome único; 404 e 403 na Collection; dois workspaces; corridas com barreira (sair do grupo e entrar no grupo enquanto o grant do grupo espera a Collection; remoção do grupo, retirada do grant próprio e retirada do grant de outro grupo esperando a mesma Room; saída do grupo durante o vínculo a outra Room; edição de agent por uma pessoa do grupo parada entre as suas leituras de grants e a retirada do grant do grupo), sem `40P01` e sem linha derivada sobrando ou faltando; a retirada pelo grupo não devolve agent; quem saiu do workspace não recebe grant novo do grupo. `can-manage-people.unit.test.ts` e `schema-migrations.unit.test.ts` (índices parciais). Os contratos e as rotas vêm no pull request seguinte, com os próprios testes. As suítes de grants, suspensão, retorno de agents e reconciliação continuam verdes.

## Quando rever

Quando grupos grandes deixarem a transação perceptível, quando o Manager (#952) precisar de um limite sobre quais Collections o grupo pode alcançar, ou quando a Governance por grupo (fatia 7) entrar.

## Em linguagem simples

O Owner pode juntar pessoas num grupo, como "Vendas", e dar ao grupo acesso a uma Collection de uma vez. Quem entra no grupo passa a ler a Collection, e volta às Rooms que dependiam dela; quem sai perde a leitura e fica suspenso nessas Rooms, como quando alguém perde o acesso pessoa a pessoa. Um acesso dado diretamente à pessoa continua valendo mesmo se ela sair do grupo. Antes de apagar um grupo, o Owner vê quem perderia o quê.
