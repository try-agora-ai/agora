# ADR-0115: Governance aceita grupos para quem cria agents e Skills, lidos sem travar o grupo

Status: proposta (#996)
Data: 2026-11-07
Origem: #996 (épico #947, fatia 7), sobre #948 (Governance) e #951 (grupos).
Emenda: ADR-0105 ("grupos servem só para Collections") no que segue; as demais garantias permanecem.

## Contexto

A #948 deu ao Owner a opção "Who can create agents": Everyone ou Owners only (com a permissão por pessoa de People). A fatia 1 do épico pedia o mesmo para Skills, que até aqui só o Owner criava (#644). A #996 pede que as duas opções aceitem grupos: só o grupo "Builders" cria agents, por exemplo. O ADR-0105 dizia que grupos servem só para Collections, e previa revê-lo quando esta fatia entrasse.

## Decisão

- **As duas opções têm três regras:** `everyone`, `owners` e `groups`, em `workspace.agent_creation` e `workspace.skill_creation`. Workspace novo nasce com `everyone` nas duas; os que existiam ficam com `owners` em Skills, como eram (a migration grava `owners` neles e só depois troca o padrão).
- **Os grupos escolhidos ficam em `governance_group`**, no módulo `library`, dono dos grupos: uma linha ativa por workspace, opção (`agents` ou `skills`) e grupo, removida por marca (ADR-0024). Toda leitura junta o `workspace_group` ativo e a participação ativa: remover o grupo, ou a pessoa sair dele, tira a permissão na requisição seguinte, sem caminho novo de escrita.
- **A decisão fica no `policy`:** `canCreateAgent` (Owner; ou `everyone`; ou a permissão por pessoa; ou `groups` e a pessoa num grupo escolhido) e `canCreateSkill` (o mesmo, sem a permissão por pessoa, que é só de agents). `canManageAgents` e `canManageSkills` partem delas: o Owner muda qualquer um; os outros só o que criaram, e só enquanto ainda podem criar. Com isso, um member que cria Skills vê em Library → Skills só as dele e as de origem Agora. O Manager não ganha nada pelo papel (ADR-0107).
- **Os fatos vêm da Library.** `findCreator` e `holdCreator` juntam o papel e as regras (identity) às opções de que a pessoa participa por grupo. Os casos de uso de agents recebem isso por `deps.agentCreators`, entregue por `withAgentLibrary`, como `agentCollections` (ADR-0082), porque a Library depende de agents.
- **Sem trava nova.** `holdCreator` toma o workspace `FOR SHARE` (ADR-0026), como antes, e lê os grupos sem travar as linhas deles: só os caminhos de grupo tomam a linha do grupo (ADR-0105), e tomá-la aqui, depois da Room em `acceptCreationProposal`, inverteria a ordem. Uma criação que corre junto com a saída da pessoa do grupo decide como antes da saída; a seguinte já é recusada.
- **Remover um grupo escolhido** marca as escolhas dele na mesma transação da remoção. Uma opção que fica sem grupo ativo passa a valer e a aparecer como `owners`, o padrão seguro, e a auditoria grava a mudança (`to: owners`, sem grupos). A coluna do workspace só é reescrita no próximo save da Governance: a remoção segura o workspace `FOR SHARE` (ADR-0105), e escrevê-lo ali pediria subir para `FOR NO KEY UPDATE`, o que deixaria duas remoções simultâneas em deadlock. Como ninguém entra por um grupo que não existe, `groups` sem grupo ativo e `owners` decidem igual.
- **Mudar a Governance** toma o workspace `FOR NO KEY UPDATE`, recebe só as opções que mudam (a outra fica como está), confere que cada grupo nomeado é ativo do workspace (senão `group_not_found`, nada muda) e substitui as escolhas. Todo caminho de grupo toma o workspace `FOR SHARE` primeiro, então a remoção de um grupo e a escolha dele não se cruzam. Cada opção que mudou grava uma linha de auditoria (`workspace.agent_creation_changed`, `workspace.skill_creation_changed`) com a regra e os ids públicos dos grupos.
- **A web** mostra as duas opções em Governance, com a escolha de grupos, e esconde os botões pelo servidor: `canCreate` da lista de agents, e `canCreateSkills` no `/me`, que decide se Library → Skills aparece.

## Alternativas rejeitadas

- **Guardar os grupos escolhidos em `identity`, ao lado das regras:** a chave estrangeira para `workspace_group` faria `identity.schema` importar `library.schema`, que já importa `identity`.
- **Travar os grupos escolhidos `FOR SHARE` ao criar:** fecharia a corrida da saída do grupo, mas a criação de Skill por proposta já segura a Room, e o grupo vem antes da Room na ordem do ADR-0105.
- **Pôr a opção em `owners` na coluna do workspace dentro da remoção do grupo:** subiria o `FOR SHARE` do workspace para escrita, em deadlock com outra remoção ao mesmo tempo.
- **Dar a quem cria Skills a gestão de todas as Skills, como o Owner:** um member mudaria as instruções de uma Skill que agents de outros usam.

## Consequências

Um Manager gerencia grupos (ADR-0107) e pode pôr a si mesmo num grupo escolhido, ganhando assim a criação de agents e Skills, como já ganha acesso a Collections pelo grupo; fica para o fundador decidir se só o Owner muda os grupos escolhidos.

Mais fácil: o Owner limita a criação a um grupo sem liberar pessoa por pessoa. Mais difícil: a lista de agents e a de Skills fazem uma consulta a mais por pedido. "Used by" de uma Skill de um member mostra os agents que a usam, inclusive os que ele não veria no catalog (ADR-0106); fica registrado no pull request.

## Como é conferido

`can-manage-agents.unit.test.ts` e `can-manage-skills.unit.test.ts` (tabela das regras, papéis e grupos); `library/governance.int.test.ts` (padrão, escolha e auditoria dos grupos, grupo de outro workspace ou removido, member e Manager recusados, criação de agents e Skills por grupo, saída do grupo e remoção do grupo, remoção do único grupo escolhido e de um entre dois, dois workspaces, migration); `schema-migrations.unit.test.ts`; `governance.routes.int.test.ts`; `Governance.test.tsx`.

## Quando rever

Quando grupos grandes tornarem a consulta perceptível, ou quando o produto pedir que um grupo também edite as Skills de outros.

## Em linguagem simples

Em Governance, o Owner escolhe quem cria agents e quem cria Skills: todos, só Owners, ou as pessoas de grupos que ele escolhe. Quem sai do grupo, ou quando o grupo é apagado, deixa de poder criar na hora. Quem cria uma Skill cuida só das suas.
