# ADR-0101: Collections têm público próprio e a gestão é delegada por grant

Status: aceita pelo fundador (2026-11-05)
Data: 2026-11-05
Origem: #890, decisão do fundador e ordem de implementação de 2026-11-05; primeira fatia #907.
Emenda: ADR-0045, ADR-0053, ADR-0054, ADR-0064, ADR-0082 e ADR-0091 no que segue; suas demais garantias permanecem.
Emendada por: ADR-0104, que permite mudar o público com impacto explícito (#910).

## Contexto

O caminho B da #890 mantém Collection como unidade de permissão e módulo de contexto. Juntas, as Collections formam o company brain. A gestão exclusiva do Owner cria um gargalo para as áreas, e grants individuais não representam conteúdo aberto à empresa. Não há entidade nova acima delas. A decisão de produto foi aceita pelo fundador em 2026-11-05, com implementação imediata.

## Decisão

- `collection.audience` é `open` ou `restricted`; `description` descreve o módulo. As linhas existentes ganham `restricted` e descrição vazia, sem abrir conhecimento. A criação na interface exige escolha explícita. O contrato antigo omitido continua restrito durante a evolução da API.
- Uma pessoa ativa do workspace lê uma Collection aberta sem grant. Quem saiu não lê nenhuma, mesmo aberta. O Owner continua lendo todas. O público é fato explícito de `canSeeCollection` e `missingCollections`; não se fabricam grants para simular acesso aberto. Isso vale para entrada, edição e retorno de agents, requisitos históricos de Rooms, busca e citações.
- `collection_grant.role` é `reader` ou `maintainer`, com `reader` para os grants existentes. Quem cuida sempre lê: o papel mora no próprio grant ativo. `canMaintainCollection` permite ao Owner ou maintainer editar nome/descrição e conceder, mudar papel e retirar grants somente naquela Collection. Retirar o grant ou sair do workspace encerra a gestão. Um maintainer pode atribuir outro maintainer.
- `canManageLibrary` continua exclusivo do Owner para criar e remover Collections, selecionar conteúdo, Connections e uploads. Um maintainer não navega nas fontes globais. Os candidatos de Access são lidos por uma rota da Collection, depois da policy, sem acesso a convites nem à gestão de membros do workspace.
- Toda escrita de nome, descrição ou grant revalida papel atual e grant de quem age sob workspace/Collection. Escritores de grants já tomam a Collection para escrita, portanto uma retirada do papel termina antes da próxima gestão ou espera essa gestão. A ordem workspace → Rooms por id → Collections por id → grants por id permanece (ADR-0054/0091); a leitura do grant do ator sob a Collection não adquire novo lock de grant fora dessa ordem.
- Concessão e retirada mantêm auditoria na transação. Uma mudança de papel registra `access.granted` na mesma transação; esse evento atesta a atribuição de acesso, sem conteúdo. Não incrementa a métrica de grants quando apenas troca o papel.
- **Público imutável nesta fatia.** Mudar público exige calcular e aplicar impacto sobre pessoas/Rooms/agents na mesma transação e ordem de locks; será #910. Company padrão em workspace novo é #909; arquivos e seleção de fontes delegados são #911. A sidebar permanece nesta entrega.
- A ADR-0082 continua exigindo que o agent só responda com o que quem pergunta pode ler e que todos os membros ativos da Room leiam o conhecimento que entra nela. Uma Collection aberta satisfaz esse requisito para membros ativos do próprio workspace. Conhecimento e Tools continuam associados ao próprio agent; o público aberto não libera uma Tool em Room que não tenha a Collection exigida (ADR-0064).
- Não poder ver continua respondendo 404; poder ler sem poder gerir responde 403. Toda consulta continua limitada por workspace.

## Alternativas rejeitadas

- **Space acima de Collection:** duplica a fronteira de permissão e refaz garantias recentes sem ganho nesta jornada.
- **Grants automáticos para todos:** deixa novos membros de fora e mistura público com concessão individual.
- **Maintainer como papel global de Library:** revela outras áreas e títulos de fontes, contrariando a decisão.
- **Troca livre de público agora:** adiciona um escritor concorrente capaz de suspender ou devolver muitas pessoas; precisa de impacto explícito e prova própria.
- **Agent usar o próprio acesso para quem não lê:** contraria a promessa do produto; nenhuma exceção é criada.

## Consequências

Áreas cuidam de descrição e acessos sem depender do Owner, e conteúdo aberto alcança também quem entrar depois. O Owner ainda escolhe o conteúdo e mantém as Connections. A leitura ganha um fato de público, preservado também no histórico de requisitos da Room. A migration usa valores constantes seguros para todas as linhas anteriores; nenhum backfill de acesso é necessário. A gestão delegada não inclui upload ou seleção de fontes nesta fatia.

## Como é conferido

`can-see-collection.unit.test.ts`, `can-maintain-collection.unit.test.ts`, `collection-audience.int.test.ts` e `collections.routes.int.test.ts`: público, gestão local, revogação, recusa de seleção/remoção, dois workspaces e contrato. Regressões existentes de entrada, grants e retorno de agents conferem a ordem de locks e o conhecimento restrito. `collection-editor.test.tsx` e `collection-page.test.tsx` conferem público/descrição e ausência de ações globais para quem cuida; navegador real em sessão própria confere a jornada. #909–#911 não estão implementadas.

## Quando rever

Ao implementar troca de público, grupos ou navegação delegada em fontes; ou quando a leitura de públicos abertos por workspace pesar nas consultas.

## Em linguagem simples

Cada Collection é uma parte do cérebro da empresa: algumas são abertas a todos da empresa, outras têm acesso por pessoa. O Owner pode nomear quem cuida daquela parte, sem dar poder sobre as demais. O agent continua respeitando quem pode ler. Nesta primeira entrega, escolhemos o público ao criar e ainda precisamos do Owner para escolher as fontes de conteúdo.
