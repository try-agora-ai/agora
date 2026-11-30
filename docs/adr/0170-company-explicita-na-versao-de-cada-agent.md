# ADR-0170: Todo agent lê a Company por padrão, escrita na versão dele como qualquer Collection, e uma Collection restrita nasce dada a grupos

Status: proposta
Data: 2026-11-29
Origem: #1409 (decisões do fundador em 2026-11-28; critérios da revisão Codex de 2026-11-28). Estende o [ADR-0082](0082-conhecimento-so-nos-agents-a-room-pede-a-uniao-das-collections-dos-seus-agents.md) (as Collections do agent), o [ADR-0101](0101-collection-audience-and-maintainers.md) (Collection aberta ou restrita) e o [ADR-0105](0105-groups-give-access-to-collections.md) (grupos dão acesso a Collections).

## Contexto

O fundador quer, como na wiki do agentes.chat, uma base da empresa toda que os agents leem e bases restritas por área. A Company já existe desde #909 e #946 (`collection.is_company`, aberta, criada com o workspace), mas nenhum agent a lê sem que alguém a escolha: pelo ADR-0082, o agent só lê as Collections da sua versão. E restringir uma Collection a uma área pedia criá-la e depois dar acesso a cada grupo.

## Decisão

- **Explícita na versão.** A Company entra no agent como qualquer Collection, numa linha de `agent_version_collection`. Não há leitura implícita: a busca, as Rooms (ADR-0082), a revisão de conhecimento e as suspensões continuam lendo só a versão.
- **Padrão na criação.** `createAgent` recebe `{ readsCompanyByDefault: true }` de quem cria em nome de uma pessoa: a rota `POST /agents` e o onboarding (`createTeam`). Sem `collectionIds`, o agent nasce com a Company; com uma lista, mesmo vazia, nasce com ela. Seeds e fixtures não pedem e ficam com o que nomeiam. A web mostra a Company marcada num agent novo e não manda nada se a pessoa não mexer.
- **Opt-out.** Quem pode editar o conhecimento do agent (`canEditAgentKnowledge`) tira a Company editando-o, como qualquer Collection. O Owner é um deles.
- **Agents existentes.** A migration 0118 dá a cada agent ativo do workspace (`origin = 'workspace'`) sem a Company uma versão nova salva pelo Ágora (`system_change = 'company_collection'`), igual à anterior mais a Company, como a 0099 fez com o modelo. Versões antigas e os Runs que as usaram não mudam. Nas Rooms em que o agent está ativo, a Company entra como uma edição a traz (`room_collection` do agent, e uma versão de permissões a mais onde ela é nova), sem evento: só o `appendEvent` escreve no log da Room. A Company é aberta, então ninguém fica sem leitura e nenhum agent é suspenso.
- **Fora.** O Metis (`origin = 'agora'`) lê com as permissões de quem pede ([ADR-0083](0083-um-assistente-so-o-metis-no-chat-pessoal-e-nos-editores-com-as-permissoes-de-quem-pede.md)); agents arquivados voltam com o que tinham.
- **Identidade.** A Company é só a de `is_company`. A 0118 cria a Company para o workspace que não tem uma marcada, pelo Owner mais antigo; o que já tem outra Collection ativa chamada "Company" fica sem (o nome está tomado, e nada vira a Company pelo nome) e é contado num NOTICE, como os agents que a ganharam. O tamanho real do backfill sai no log do pre-deploy.
- **Novas fontes e grupos.** O que entra na Company, os agents passam a ler. A Company não depende de grupo; uma Collection restrita por grupo segue os grants derivados do ADR-0105.
- **Restrita por área num passo.** `POST /collections` aceita `groupIds` (contrato aditivo), só numa Collection restrita: os grupos ganham leitura na transação da criação, com o grant derivado e a entrada de auditoria de cada pessoa ainda no workspace, como `grantGroupAccess`. Um grupo que não é do workspace recusa a criação inteira (`group_not_found`, 404). A web oferece os grupos ao escolher "Restricted" e marca os de quem cria.
- **Library.** A Company aparece como "Whole company"; uma restrita diz quantas pessoas a leem, quando a API conta.

## Alternativas rejeitadas

- **Company implícita para todo agent (sem linha na versão), com uma marca de opt-out:** cada leitura do conhecimento (busca, Rooms, revisão, suspensão, a versão que o Run usou) precisaria somar a Company e conhecer a marca; duas regras para a mesma pergunta divergem.
- **Padrão dentro do caso de uso para toda criação:** mudava o conhecimento dos agents de seeds e de mais de 50 testes de runs e Tools que não falam de conhecimento.
- **Gravar a Company nas versões atuais, sem versão nova:** versões são só de inserção (migration 0006), e o Run perderia a versão que usou.
- **Promover pelo nome uma Collection "Company" existente:** o #946 recusou; uma restrita viraria aberta sem ninguém decidir.
- **Grupos dados depois da criação, por `PUT /collections/:id/groups/:groupId`:** dois passos e uma Collection restrita sem leitores no meio; a criação já é uma transação.

## Consequências e riscos

- A Room não registra no log a entrada da Company feita pela migration; ela aparece pelas linhas da Room.
- Uma web anterior a este ADR recusa `editReason = company_collection` na resposta; a web e a API sobem juntas.
- Um agent criado pela API sem `collectionIds` muda de comportamento: passa a ler a Company.

## Como é conferido

- `packages/domain/src/modules/agents/company-knowledge.int.test.ts`: padrão, opt-out, escolha explícita, seed e dois workspaces.
- `packages/domain/src/modules/library/company-for-every-agent.int.test.ts`: a 0118 em workspace com e sem Company, nome tomado, agent arquivado, Room e segunda execução.
- `packages/domain/src/modules/library/create-collection-groups.int.test.ts` e `apps/api/src/routes/groups.routes.int.test.ts`: criação por grupo, 404 de quem está fora e grupo de outro workspace.
- `apps/api/src/routes/agents.routes.int.test.ts`: `POST /agents` sem e com lista vazia.
- Componentes: `collection-editor.groups.test.tsx`, `collection-catalog-item.test.tsx`, `agent-builder.test.tsx`, `agent-page.test.tsx`.
