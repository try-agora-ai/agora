# ADR-0045: Collections e grants ficam no módulo `library` do domínio, a árvore vem do Core pela porta `LibraryIndex`, e conceder e retirar acesso gravam no `audit_entry`

Status: proposta; emendada (ADR-0054)
Data: 2026-10-18
Origem: #245. Aplica o épico #2 ("Decisões já tomadas": só o Owner gerencia a Library; seleção sempre dinâmica) e o ADR-0042.

## Contexto

A #245 cria a Collection (nome, itens escolhidos nos data sources do Core), o grant pessoa por pessoa e a navegação pela árvore de cada data source. O modelo põe a Collection em Library & Connections e os grants em Authz & Grants. O Core (ADR-0042) listava os filhos de um nó, mas não os data sources de um workspace nem um nó pelo id, e o log de auditoria (ADR-0031) só tinha um tipo, preso a uma Room. O Biome barra ciclo de import entre arquivos (`noImportCycles`).

## Decisão

- **Um módulo do domínio, `library`**, com as tabelas `collection`, `collection_item` e `collection_grant` e os casos de uso das duas peças do modelo (os de grant em `grant-access.ts`, `revoke-access.ts`, `list-grants.ts` e `grants.repo.ts`). O grant aponta para a Collection e a Collection é vista pelo grant: em dois módulos, um importaria o outro e vice-versa.
- **A Collection guarda a escolha, não o conteúdo.** Cada item é um data source inteiro (`node_id` nulo) ou um nó, com o título e o tipo que o Core deu na escolha. A busca aplica "descendente de" (DEC-053); nada é congelado.
- **Exclusão lógica em tudo (ADR-0024):** remover a Collection marca a linha (`removed`); trocar os itens marca os que saíram e insere os novos, e o item mantido fica como estava; retirar o acesso marca o grant (`revoked`, com quem e quando). Os índices únicos são parciais "enquanto ativo": nome da Collection no workspace, sem distinguir maiúsculas; um nó por Collection; um grant por pessoa e Collection.
- **Permissão no `policy`:** `canManageLibrary` (só Owner) e `canSeeCollection` (Owner, ou grant ativo), decididas pelo papel lido no banco, não o da sessão. Quem não vê a Collection recebe `collection_not_found` (404); o member que a vê por um grant recebe `forbidden` (403) ao tentar mudá-la.
- **Concorrência:** toda mudança segura a linha do workspace (`FOR SHARE`, ADR-0026) e depois a da Collection (`FOR UPDATE`); dois grants à mesma pessoa se enfileiram e o segundo não grava nada. Emendado pelo ADR-0054: conceder e retirar travam, entre o workspace e a Collection, as Rooms em que a pessoa pode ser suspensa ou devolvida, e suspendem ou devolvem a pessoa nelas na mesma transação. O nome único é garantido pelo índice, e a violação vira `collection_name_taken`.
- **Porta `LibraryIndex`** (`ports/library-index.ts`): `listDataSources`, `listNodes` e `findNodes`, com ids sem prefixo. O adaptador `adapters/core/core-library-index.ts` chama o Core por HTTP com o `CoreContract` gerado e o token `api` (`CORE_URL`, `CORE_API_TOKEN`, opcionais: sem eles a API sobe e as rotas da Library falham). O `CORE_URL` pode terminar em barra: o adaptador a tira antes de montar o caminho. Os testes usam `FakeLibraryIndex`.
- **Duas rotas novas no Core**, no mesmo estilo das outras (`POST`, JSON, workspace no corpo): `/v1/data-sources/list` e `/v1/nodes/find` (até 256 ids; os que o data source não tem, ou que foram removidos, ficam de fora). Os itens são conferidos nelas antes da transação, fora de qualquer trava, e depois da checagem de permissão: quem não pode mudar a Collection recebe a mesma recusa para um nó que existe e para um que não existe, sem que o Core seja consultado. A transação confere a permissão de novo, sob as travas.
- **Métrica de grants ativos (ADR-0014):** `agora.library.grant.active`, um `UpDownCounter` de `@agora/telemetry` sem atributo nenhum, que a rota move em +1 a cada grant novo e −1 a cada retirada. Cada processo conta o que mudou desde que subiu; o número absoluto de cada workspace está na linha de log de cada mudança (`activeGrants`).
- **Auditoria no `audit_entry`:** os tipos `access.granted` e `access.revoked`, com `actor_id`, `subject_id` (a pessoa) e `collection_id`, gravados na transação do grant. `room_id` passa a ser anulável, e uma constraint exige, por tipo, exatamente o que ele carrega. Não há chave estrangeira de `collection_id` para `collection`: `rooms` é dono da tabela e `library` grava nela, então `rooms` não pode importar `library`; a entrada é gravada na transação que travou a Collection ativa.

## Alternativas rejeitadas

- **Módulos `library` e `grants` separados, como no modelo:** ciclo de import (o grant precisa da Collection; listar e abrir a Collection precisam do grant), barrado pelo `noImportCycles`; com ele desligado, o Vitest avaliou um repositório antes do schema do próprio módulo.
- **Tabela de auditoria própria para os grants:** o glossário tem um só log de auditoria, e a aba "Access log" vai mostrar todos os tipos juntos.
- **Mover `audit_entry` para um módulo `audit` agora:** ele precisaria da `room` e da `collection`, e `rooms` precisaria dele para as aberturas: o mesmo ciclo, com mais arquivos movidos.
- **Chave estrangeira de `audit_entry.collection_id` com a migration escrita à mão:** o snapshot do Drizzle não a conheceria, e o schema deixaria de descrever o banco.
- **Conferir os nós listando a árvore no lado TypeScript:** exigiria saber o caminho de cada nó e várias chamadas por item; o Core já tem o índice por `external_id`.
- **Título do item lido do Core a cada leitura da Collection:** a Collection deixaria de abrir com o Core fora do ar; o título guardado na escolha basta para a lista.

## Consequências

- Mais fácil: as Rooms (#248) e a busca leem as Collections e os grants de um módulo só; a tela (#258) tem a árvore e os itens prontos.
- Mais difícil: o modelo tem duas peças (Library & Connections, Authz & Grants) num módulo de código; quem procura os grants acha os arquivos `grant-*` em `modules/library`.
- O épico 3 (Policy Kernel lendo grants com `FOR SHARE`) lê pelo `index.ts` de `library`.
- Proibido: decidir acesso a Collection fora de `canSeeCollection` e `canManageLibrary`; apagar linha de `collection`, `collection_item` ou `collection_grant`; gravar `access.*` fora da transação do grant.

## Como é conferido

- `modules/policy/can-manage-library.unit.test.ts` e `can-see-collection.unit.test.ts`.
- `modules/library/collection-access.int.test.ts` (member sem grant recebe 404, com grant abre, retirado volta ao 404), `collections.int.test.ts` (itens, nó desconhecido, nome único e removido, corrida de nomes com barreira, remoção marcada, member recusado, member recusado antes do Core para nó existente e inexistente, papel do banco, troca de itens, outro workspace, navegação) e `grant-access.int.test.ts` (auditoria, idempotência, corrida de grants com barreira, pessoa de fora, member recusado, lista de grants).
- `adapters/core/core-library-index.adapter.int.test.ts`, contra um Core falso na rede (inclusive `CORE_URL` com barra final); `packages/telemetry/src/library-metrics.unit.test.ts` e `apps/api/src/telemetry.int.test.ts` (o grant exporta a métrica, sem o workspace); `apps/api/src/routes/collections.routes.int.test.ts`; `config.unit.test.ts`.
- `rust/crates/core/tests/library.rs`, com Postgres e Qdrant reais; `bun run check:core-schemas`.

## Quando rever

Quando o épico 3 precisar dos grants num serviço ou pacote separado, quando o painel geral de auditoria pedir `audit_entry` num módulo próprio, ou quando um data source tiver nós demais para conferir 256 por chamada.

## Em linguagem simples

O Owner monta uma Collection escolhendo páginas, pastas, arquivos ou uma fonte inteira, e dá acesso a ela pessoa por pessoa. O sistema confere no núcleo de dados que o que foi escolhido existe e guarda só a escolha: o que for criado depois dentro de uma pasta escolhida entra sozinho. Nada é apagado de verdade; remover e retirar acesso deixam o registro marcado, e cada concessão e retirada fica no log de auditoria, com quem fez, para quem e em que Collection. O custo é que, no código, Collections e acessos moram juntos, embora o desenho da arquitetura os separe.
