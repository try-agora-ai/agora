# ADR-0101: Collections têm público próprio e a gestão é delegada por grant

Status: aceita pelo fundador (2026-11-05); emendada (ADR-0105: acesso também por grupo)
Data: 2026-11-05
Origem: #890, decisão do fundador e ordem de implementação de 2026-11-05; primeira fatia #907. Emendada em 2026-11-07 por #911 (decisão do fundador de 2026-11-06): quem cuida envia arquivos; e por #955: quem cuida e o Owner removem arquivos da pasta.
Emenda: ADR-0045, ADR-0053, ADR-0054, ADR-0064, ADR-0082 e ADR-0091 no que segue; suas demais garantias permanecem.
Emendada por: ADR-0104, que permite mudar o público com impacto explícito (#910).

## Contexto

O caminho B da #890 mantém Collection como unidade de permissão e módulo de contexto. Juntas, as Collections formam o company brain. A gestão exclusiva do Owner cria um gargalo para as áreas, e grants individuais não representam conteúdo aberto à empresa. Não há entidade nova acima delas. A decisão de produto foi aceita pelo fundador em 2026-11-05, com implementação imediata.

## Decisão

- `collection.audience` é `open` ou `restricted`; `description` descreve o módulo. As linhas existentes ganham `restricted` e descrição vazia, sem abrir conhecimento. A criação na interface exige escolha explícita. O contrato antigo omitido continua restrito durante a evolução da API.
- Uma pessoa ativa do workspace lê uma Collection aberta sem grant. Quem saiu não lê nenhuma, mesmo aberta. O Owner continua lendo todas. O público é fato explícito de `canSeeCollection` e `missingCollections`; não se fabricam grants para simular acesso aberto. Isso vale para entrada, edição e retorno de agents, requisitos históricos de Rooms, busca e citações.
- `collection_grant.role` é `reader` ou `maintainer`, com `reader` para os grants existentes. Quem cuida sempre lê: o papel mora no próprio grant ativo. `canMaintainCollection` permite ao Owner ou maintainer editar nome/descrição e conceder, mudar papel e retirar grants somente naquela Collection. Retirar o grant ou sair do workspace encerra a gestão. Um maintainer pode atribuir outro maintainer.
- `canManageLibrary` continua exclusivo do Owner para criar e remover Collections, selecionar conteúdo de Connections, gerir Connections e enviar ou remover arquivos pela Library. Um maintainer não navega nas fontes globais. Os candidatos de Access são lidos por uma rota da Collection, depois da policy, sem acesso a convites nem à gestão de membros do workspace.
- **Arquivos delegados (#911, emenda de 2026-11-07).** Seguindo a Dust (Folders pertencem a um Space), `canMaintainCollection` também permite enviar um arquivo direto para aquela Collection (`POST /collections/:id/files`). O arquivo vai para a **pasta da Collection**: uma Connection `collection_folder`, com data source próprio, ligada só a ela (`connection.collection_id`, uma ativa por Collection). Não vai para o Files do workspace: o arquivo vira item somente daquela Collection, com o nome como título, e nunca entra por "Everything in Files" de outra. A pasta não aparece em `listLibraryDataSources` nem abre em `listLibraryNodes`; `resolveItems` a recusa como `data_source_not_found` em qualquer Collection, inclusive na própria; a edição dos itens pelo Owner mantém os arquivos da pasta como estão; e ela não é removida como Connection. Quem cuida não vê a lista global de arquivos nem as fontes; o Owner continua escolhendo o conteúdo de Connections (Notion, Drive, MCP) e do Files do workspace, e usa a mesma pasta quando envia pela tela da Collection. A permissão é conferida antes de olhar o arquivo e de chamar os Connectors, de novo sob o lock do workspace e da Collection ao garantir a pasta, e uma última vez ao incluir o item; se o papel caiu enquanto o arquivo viajava, o arquivo é retirado dos Connectors e a resposta é a recusa. Ao remover a Collection, a pasta fica inacessível: nenhuma outra Collection a escolhe e nenhuma listagem a mostra. Sites como fonte ficam fora.
- **Remover arquivos da pasta (#955, emenda de 2026-11-07).** `canMaintainCollection` também permite remover um arquivo da pasta daquela Collection (`DELETE /collections/:id/files/:fileId`), na aba Content da página da Collection, com confirmação. Só se remove arquivo que os Connectors listam na pasta da própria Collection: um arquivo do Files do workspace ou da pasta de outra Collection responde 404, como um que não existe. O papel é conferido antes de perguntar aos Connectors e de novo sob o lock do workspace e da Collection, onde o item é marcado removido; depois os Connectors tiram o arquivo do Core, e a remoção entra na auditoria (`file.removed`). Se os Connectors falham, a resposta é 503 e uma nova tentativa conclui. Não há recusa por Room: o arquivo é conteúdo só daquela Collection, como um item que o Owner tira no editor. O editor de itens não oferece remover arquivo da pasta, para não prometer uma remoção que o salvamento ignoraria. Na interface e nas citações, a pasta se chama "Collection files", com a marca de arquivo, e não "Files".
- Toda escrita de nome, descrição ou grant revalida papel atual e grant de quem age sob workspace/Collection. Escritores de grants já tomam a Collection para escrita, portanto uma retirada do papel termina antes da próxima gestão ou espera essa gestão. A ordem workspace → Rooms por id → Collections por id → grants por id permanece (ADR-0054/0091); a leitura do grant do ator sob a Collection não adquire novo lock de grant fora dessa ordem.
- Concessão e retirada mantêm auditoria na transação. Uma mudança de papel registra `access.granted` na mesma transação; esse evento atesta a atribuição de acesso, sem conteúdo. Não incrementa a métrica de grants quando apenas troca o papel.
- **Público imutável nesta fatia.** Mudar público exige calcular e aplicar impacto sobre pessoas/Rooms/agents na mesma transação e ordem de locks; será #910. Company padrão em workspace novo é #909; arquivos delegados são #911 (seleção de fontes continua só do Owner). A sidebar permanece nesta entrega.
- A ADR-0082 continua exigindo que o agent só responda com o que quem pergunta pode ler e que todos os membros ativos da Room leiam o conhecimento que entra nela. Uma Collection aberta satisfaz esse requisito para membros ativos do próprio workspace. Conhecimento e Tools continuam associados ao próprio agent; o público aberto não libera uma Tool em Room que não tenha a Collection exigida (ADR-0064).
- Não poder ver continua respondendo 404; poder ler sem poder gerir responde 403. Toda consulta continua limitada por workspace.

## Alternativas rejeitadas

- **Space acima de Collection:** duplica a fronteira de permissão e refaz garantias recentes sem ganho nesta jornada.
- **Grants automáticos para todos:** deixa novos membros de fora e mistura público com concessão individual.
- **Maintainer como papel global de Library:** revela outras áreas e títulos de fontes, contrariando a decisão.
- **Troca livre de público agora:** adiciona um escritor concorrente capaz de suspender ou devolver muitas pessoas; precisa de impacto explícito e prova própria.
- **Agent usar o próprio acesso para quem não lê:** contraria a promessa do produto; nenhuma exceção é criada.

## Consequências

Áreas cuidam de descrição e acessos sem depender do Owner, e conteúdo aberto alcança também quem entrar depois. O Owner ainda escolhe o conteúdo e mantém as Connections. A leitura ganha um fato de público, preservado também no histórico de requisitos da Room. A migration usa valores constantes seguros para todas as linhas anteriores; nenhum backfill de acesso é necessário. Desde #911, a gestão delegada inclui enviar arquivos para a própria Collection e, desde #955, removê-los; seleção de conteúdo de Connections continua do Owner.

## Como é conferido

`can-see-collection.unit.test.ts`, `can-maintain-collection.unit.test.ts`, `collection-audience.int.test.ts` e `collections.routes.int.test.ts`: público, gestão local, revogação, recusa de seleção/remoção, dois workspaces e contrato. Regressões existentes de entrada, grants e retorno de agents conferem a ordem de locks e o conhecimento restrito. `collection-editor.test.tsx` e `collection-page.test.tsx` conferem público/descrição e ausência de ações globais para quem cuida; navegador real em sessão própria confere a jornada. #955: `remove-collection-file.int.test.ts`, `collection-files.routes.int.test.ts` e `collection-page.folder.test.tsx` conferem a remoção por quem cuida e pelo Owner, 403 para quem lê, 404 para quem não vê (dois workspaces) e para arquivo fora da pasta, o papel perdido enquanto espera o lock e o nome "Collection files" nas telas e nas citações. #911: `upload-collection-file.int.test.ts`, `collection-files.routes.int.test.ts` e `collection-page.upload.test.tsx` conferem envio por quem cuida e pelo Owner, 403 para quem lê, 404 para quem não vê (dois workspaces), retirada do papel antes dos Connectors e durante o envio, ausência da lista global para quem cuida, e a pasta própria: fora de "Everything in Files" de uma Collection aberta, fora do browse, recusada por outra Collection e por outro workspace, mantida na edição dos itens.

## Quando rever

Ao implementar troca de público, grupos ou navegação delegada em fontes; ou quando a leitura de públicos abertos por workspace pesar nas consultas.

## Em linguagem simples

Cada Collection é uma parte do cérebro da empresa: algumas são abertas a todos da empresa, outras têm acesso por pessoa. O Owner pode nomear quem cuida daquela parte, sem dar poder sobre as demais. O agent continua respeitando quem pode ler. Escolhemos o público ao criar. Quem cuida pode enviar arquivos para a própria Collection e removê-los; o conteúdo vindo de Notion, Drive e outras Connections continua escolhido pelo Owner.
