# ADR-0170: Todo agent lê a Company por padrão, escrita na versão dele como qualquer Collection, e uma Collection restrita nasce dada a grupos e pessoas

Status: proposta
Data: 2026-11-29
Origem: #1409 (decisões do fundador em 2026-11-28; critérios da revisão Codex de 2026-11-28). Estende o [ADR-0082](0082-conhecimento-so-nos-agents-a-room-pede-a-uniao-das-collections-dos-seus-agents.md) (as Collections do agent), o [ADR-0101](0101-collection-audience-and-maintainers.md) (Collection aberta ou restrita) e o [ADR-0105](0105-groups-give-access-to-collections.md) (grupos dão acesso a Collections).

## Contexto

O fundador quer, como na wiki do agentes.chat, uma base da empresa toda que os agents leem e bases restritas por área. A Company já existe desde #909 e #946 (`collection.is_company`, aberta, criada com o workspace), mas nenhum agent a lê sem que alguém a escolha: pelo ADR-0082, o agent só lê as Collections da sua versão. E restringir uma Collection a uma área pedia criá-la e depois dar acesso a cada grupo.

## Decisão

- **Explícita na versão.** A Company entra no agent como qualquer Collection, numa linha de `agent_version_collection`. Não há leitura implícita: a busca, as Rooms (ADR-0082), a revisão de conhecimento e as suspensões continuam lendo só a versão.
- **Padrão na criação.** `createAgent` recebe `{ readsCompanyByDefault: true }` de quem cria em nome de uma pessoa: a rota `POST /agents` e o onboarding (`createTeam`). Sem `collectionIds`, o agent nasce com a Company; com uma lista, mesmo vazia, nasce com ela. Seeds e fixtures não pedem e ficam com o que nomeiam. A web mostra a Company marcada num agent novo e não manda nada se a pessoa não mexer.
- **Opt-out.** Quem pode editar o conhecimento do agent (`canEditAgentKnowledge`) tira a Company editando-o, como qualquer Collection. O Owner é um deles.
- **Agents existentes.** A migration 0121 dá a cada agent ativo do workspace (`origin = 'workspace'`) sem a Company uma versão nova, igual à anterior mais a Company, como a 0099 fez com o modelo. Versões antigas e os Runs que as usaram não mudam (versões são só de inserção, migration 0006). A versão nova fica com `system_change` nulo e o autor da anterior, como a 0099 guardou o autor: a API que ainda atende durante o pre-deploy só aceita os motivos que conhece e recusaria um novo. Nas Rooms em que o agent está ativo, a Company entra como uma edição a traz (`room_collection` do agent, e uma versão de permissões a mais onde ela é nova), sem evento: só o `appendEvent` escreve no log da Room. A Company é aberta, então ninguém fica sem leitura e nenhum agent é suspenso. Nenhuma tabela é alterada, e a migration trava as linhas dos agents primeiro, em ordem de id, e só depois toca uma Collection, a ordem de uma edição.
- **Fora.** O Metis (`origin = 'agora'`) lê com as permissões de quem pede ([ADR-0083](0083-um-assistente-so-o-metis-no-chat-pessoal-e-nos-editores-com-as-permissoes-de-quem-pede.md)); agents arquivados voltam com o que tinham.
- **Identidade.** A Company é só a de `is_company`. A 0121 cria a Company para o workspace que não tem uma marcada, pelo Owner mais antigo. O que já tem outra Collection ativa chamada "Company" (uma restrita, que o #946 não marcou) a mantém com tudo o que tem, renomeada "Company (restricted)" (ou, com esse nome também tomado, "Company (restricted <8 primeiros caracteres do id>)"), e ganha a Company: nada vira a Company pelo nome. NOTICEs contam as renomeadas, os workspaces que ainda ficaram sem Company e os agents que a ganharam; o tamanho real do backfill sai no log do pre-deploy.
- **Novas fontes e grupos.** O que entra na Company, os agents passam a ler. A Company não depende de grupo; uma Collection restrita por grupo segue os grants derivados do ADR-0105.
- **Restrita por área num passo.** `POST /collections` aceita `groupIds` e `userIds` (contrato aditivo), só numa Collection restrita: grupos e pessoas ganham leitura na transação da criação, com os grants e as entradas de auditoria que `grantGroupAccess` e `grantAccess` escrevem. Um grupo ou uma pessoa que não é do workspace recusa a criação inteira (`group_not_found` ou `person_not_found`, 404). A web oferece os grupos e as pessoas (fora os Owners, que sempre leem) ao escolher "Restricted" e marca os grupos de quem cria.
- **Library.** A Company aparece como "Whole company"; uma restrita diz quantas pessoas a leem, quando a API conta.

## Alternativas rejeitadas

- **Company implícita para todo agent (sem linha na versão), com uma marca de opt-out:** cada leitura do conhecimento (busca, Rooms, revisão, suspensão, a versão que o Run usou) precisaria somar a Company e conhecer a marca; duas regras para a mesma pergunta divergem.
- **Padrão dentro do caso de uso para toda criação:** mudava o conhecimento dos agents de seeds e de mais de 50 testes de runs e Tools que não falam de conhecimento.
- **Um motivo novo em `system_change` (`company_collection`) para dizer "salva pelo Ágora":** a API anterior, ainda no ar durante o pre-deploy, recusa o valor e responderia 500 ao ler os agents migrados; pediria dois deploys (leitores primeiro, backfill depois).
- **Gravar a Company nas versões atuais, sem versão nova:** versões são só de inserção (migration 0006), e o Run perderia a versão que usou.
- **Promover pelo nome uma Collection "Company" existente:** o #946 recusou; uma restrita viraria aberta sem ninguém decidir.
- **Deixar sem Company o workspace com uma "Company" restrita:** o critério da #1409 pede a Company em todo workspace; renomear mantém o conteúdo e o acesso.
- **Grupos dados depois da criação, por `PUT /collections/:id/groups/:groupId`:** dois passos e uma Collection restrita sem leitores no meio; a criação já é uma transação.

## Consequências e riscos

- A Room não registra no log a entrada da Company feita pela migration; ela aparece pelas linhas da Room.
- A versão que a migration salva aparece como do autor da anterior ("Last edited by"), sem dizer que foi o Ágora.
- A Collection "Company" restrita de um workspace legado passa a se chamar "Company (restricted)".
- Um agent criado pela API sem `collectionIds` muda de comportamento: passa a ler a Company.

## Como é conferido

- `packages/domain/src/modules/agents/company-knowledge.int.test.ts`: padrão, opt-out, escolha explícita, seed e dois workspaces.
- `packages/domain/src/modules/library/company-for-every-agent.int.test.ts`: a 0121 em workspace com e sem Company, a homônima renomeada com o acesso, agent arquivado, Metis, a versão anterior intacta, Room e segunda execução.
- `packages/domain/src/modules/library/company-search.int.test.ts`: fonte nova na Company chega à busca do agent na Room.
- `packages/domain/src/modules/library/create-collection-groups.int.test.ts` e `apps/api/src/routes/groups.routes.int.test.ts`: criação por grupo e por pessoa, 404 de quem está fora, grupo e pessoa de outro workspace, e quem entra ou sai do grupo depois.
- `apps/api/src/routes/agents.routes.int.test.ts`: `POST /agents` sem e com lista vazia.
- Componentes: `collection-editor.groups.test.tsx`, `collection-catalog-item.test.tsx`, `agent-builder.test.tsx`.
