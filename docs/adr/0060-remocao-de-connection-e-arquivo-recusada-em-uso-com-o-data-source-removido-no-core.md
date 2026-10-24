# ADR-0060: Remover uma Connection ou um arquivo é recusado quando uma Room usa o conteúdo; senão a API marca e audita numa transação, e os Connectors param o sync e tiram do Core, que passa a recusar o data source removido

Status: proposta
Data: 2026-10-24
Origem: #316. Aplica o ADR-0024, o ADR-0026 (ordem de travas), o ADR-0042 (com a limpeza pendente do #324), o ADR-0044, o ADR-0045, o ADR-0046, o ADR-0047 e o #288 (versão de cada escrita). Decisão de produto do orquestrador na issue (2026-10-23): o que alimenta uma Collection vinculada a uma Room é bloqueado, como o `collection_in_use` (#248).

## Contexto

Não havia como tirar da busca uma Connection conectada por engano nem um arquivo enviado que não devia. A remoção atravessa três serviços: a API (a Connection, os itens das Collections e o log de auditoria), os Connectors (o sync, a fila de upsert e os arquivos) e o Core (os documentos e os trechos no Qdrant), e mais o cofre (a credencial). Um sync em andamento pode pôr um documento na fila depois de a remoção listar o que tirar, e uma remoção pode falhar no meio, como a de documento do #324.

## Decisão

- **Bloqueio em uso.** Se o que é removido alimenta alguma Collection vinculada a uma Room, nada muda e a API responde 409 `source_in_use`, com `roomCount` (Rooms distintas) e `collectionCount` (Collections vinculadas). Uma Collection é alimentada por uma Connection quando tem item do data source dela; por um arquivo, quando escolheu o arquivo ou o data source inteiro dos arquivos.
- **Permissão.** Só quem gerencia a Library remove (`canManageLibrary`, papel lido sob a trava do workspace). Member recebe `forbidden` (403); uma Connection ou um arquivo de outro workspace, 404, como um que não existe.
- **Ordem de travas (ADR-0026).** Workspace (`FOR SHARE`, `holdActiveRole`), depois a Connection (`FOR UPDATE`, só na remoção de Connection), depois as Collections alimentadas (`FOR UPDATE`, por id). O vínculo segura a Collection em `FOR SHARE` (ADR-0047): um vínculo em andamento termina antes e é contado; um que chega depois espera a remoção e vincula uma Collection já sem o item. Ninguém trava a Connection depois de uma Collection, então a nova etapa não fecha ciclo.
- **API, numa transação:** a Connection marcada `removed` (ADR-0024), os itens que a escolheram marcados `removed` e uma entrada `connection.removed` no `audit_entry`, com `connection_id`. Para um arquivo, os itens que o escolheram (não o item do data source inteiro dos arquivos) e, depois que os Connectors confirmam, `file.removed`, com `file_id`. Um índice único parcial por workspace e alvo faz a entrada valer uma vez: repetir, ou uma nova tentativa depois do commit, não grava outra. Do commit em diante, nenhuma busca de Room alcança o conteúdo.
- **API, depois do commit e fora de trava:** pede aos Connectors a remoção (`LibrarySources.removeConnection`, `removeFile`) e, para a Connection, retira a credencial no cofre (`ConnectionCredentials.retire`), nessa ordem: retirada antes, a credencial faria o sync em andamento pausar à espera de reconexão. Uma falha responde 503 `source_unavailable`; a repetição acha a Connection já removida, não audita de novo e refaz só essa parte.
- **Connectors, Connection** (`POST /v1/connections/remove`): numa transação, o connector é marcado `removed` com o `sync_id` tirado, e os arquivos da Connection, se for a dos arquivos, marcados `removed`; depois, o Core remove o data source. Um connector removido é como um que não existe: `findConnector` e `lockConnector` não o leem, então o lote em andamento termina como `superseded` no próximo passo e nada mais chama o Notion ou o Drive.
- **Connectors, arquivo** (`POST /v1/files/{id}/remove`): o Core primeiro, por `removeDocument` com uma versão tirada agora (#288), acima da do upsert do arquivo, que, se ainda estiver na fila, chega superado; só depois o arquivo é marcado. Marcado antes, ele sairia da lista com o Core ainda tendo o texto, e o Owner não teria onde tentar de novo.
- **Objeto no bucket:** fica (ADR-0024). Um arquivo removido não tem mais endereço de download (`fileUrl` não o lê); apagar o objeto é a decisão de LGPD que a issue deixa fora.
- **Core** (`POST /v1/data-sources/remove`, migration `0004_data_source_removal`): o data source ganha `status` e `removed_at`. A mesma transação marca o data source e cada documento ativo dele, com a limpeza pendente de cada um (`pending_index_cleanup`, #324). Depois, os trechos saem do Qdrant por filtro de workspace e data source, em cada collection que as limpezas pendentes guardam, e só então as limpezas são encerradas; uma falha as deixa pendentes, e a repetição termina. Um data source removido não é listado, não é buscado (`active_documents` exige o data source ativo), não aceita escrita (`data_source_not_found`) e `findNodes` o desconhece, então a citação antiga mostra "deleted" (#285).
- **Upsert em andamento no Core:** a publicação do upsert segura a linha do data source em `FOR SHARE` e só publica se ele estiver ativo; a remoção, que atualiza a linha, espera por ela. Um upsert que leu o data source ativo antes da remoção e chega à publicação depois é recusado e apaga do Qdrant os trechos que acabou de escrever, que a limpeza da remoção pode ter perdido.
- **Observabilidade (ADR-0014):** uma linha de log por remoção e resultado na API (`library file removal`, `library connection removal`), nos Connectors (`file removed`, `connection removed`) e no Core (`data source removed`), só com ids e o resultado; o contador `agora.library.removal.count`, com `agora.library.removal.target` (`file`, `connection`) e `agora.library.removal.outcome`. Nunca o nome do arquivo nem o título.

## Alternativas rejeitadas

- **Avisar em vez de bloquear:** a Room perderia conteúdo com uma confirmação que quem a usa não vê; a decisão da issue foi bloquear, como o `collection_in_use`, e o fundador pode rever até o merge.
- **Tirar cada documento da Connection pelo `removeDocument`, a partir da lista dos Connectors:** um lote em andamento põe na fila um documento novo depois da lista, com versão mais antiga mas sem escrita posterior do mesmo documento, e o Core o aceitaria. Remover o data source inteiro, recusando as escritas seguintes, fecha essa corrida sem depender da lista.
- **Chamar os Connectors e o cofre dentro da transação da API:** seguraria a linha do workspace e as Collections durante chamadas de rede (skill `arquitetura`).
- **Chamar os Connectors antes da transação da API:** um vínculo feito entre a checagem e a marcação faria a Room perder o conteúdo sem aviso, que é o que o bloqueio existe para impedir.
- **Workflow do Temporal para a limpeza (o "scrub" da Dust):** a repetição pela API, com as remoções idempotentes, converge sem mais uma peça a operar; a falta de uma varredura está nas consequências.
- **Apagar o objeto do arquivo no bucket:** contraria o ADR-0024 e antecipa a decisão de LGPD.

## Consequências

- Mais fácil: o Owner tira da busca uma fonte errada, e a citação antiga diz "deleted".
- Mais difícil: tirar um arquivo de uma Collection do data source inteiro dos arquivos vinculada a uma Room pede desvincular antes; é o custo do bloqueio.
- Se os Connectors ou o Core falham depois do commit, a Connection já saiu da lista e nenhuma Room a busca, mas o sync e os documentos no Core seguem até alguém repetir a remoção (`DELETE` da mesma Connection). Não há varredura que repita sozinha; se for preciso, é uma issue.
- Um item de Collection gravado ao mesmo tempo que a remoção, numa Collection que não tinha item da Connection, pode ficar apontando para o data source removido; ele não acha nada no Core.
- Trechos que um upsert recusado não conseguiu apagar do Qdrant (o Qdrant fora no meio) ficam órfãos sob um data source removido: nunca aparecem na busca, da mesma classe do limite do #323.
- Proibido: remover sem a checagem de uso sob as travas acima; auditar a remoção fora do índice único; chamar o Core para um data source removido esperando que ele volte (não há restauração: uma Connection nova cria outro data source).

## Como é conferido

- `rust/crates/core/tests/data_source_removal.rs`: o data source removido sai da busca, do índice, da lista de nós e da lista de data sources; uma escrita depois é recusada; remover duas vezes; outro workspace e outro data source intactos; a remoção que falhou no Qdrant termina na repetição; um upsert em andamento durante a remoção não publica nem deixa trechos (barreira na linha do data source).
- `apps/connectors/src/http/removal.int.test.ts`: o arquivo sai do Core, da lista e do endereço, duas vezes sem erro; outro workspace não o acha; com o Core fora, o arquivo continua listado; a Connection removida no meio de um lote não lê mais o Notion e o data source sai do Core; a Connection dos arquivos tira os arquivos da lista; o Core fora e a repetição. `src/sync/drive-sync.int.test.ts`: o mesmo para o Drive.
- `packages/domain/src/modules/library/remove-source.int.test.ts`: a Connection sai da lista, do cofre, dos Connectors e das Collections, com uma entrada de auditoria; duas vezes; member e outro workspace; em uso, com as contagens; o vínculo em andamento é esperado e a remoção recusada (barreira na linha da pessoa); os Connectors fora e a repetição; o arquivo, duas vezes, sozinho ou pelo data source inteiro em uso; e a busca do agent sem o arquivo ou a Connection removidos, com a citação antiga "deleted".
- `apps/api/src/routes/library-removal.routes.int.test.ts` e `src/http/origin-check.int.test.ts`; `packages/telemetry/src/library-metrics.unit.test.ts`; `apps/web/src/screens/Work.files.test.tsx` e `Work.connections.test.tsx`.
- `./scripts/smoke-images.sh`: com o Core de verdade, o arquivo removido não é mais achado, e a Connection removida tira do Core os documentos do data source.

## Quando rever

Quando o fundador decidir aviso em vez de bloqueio, quando uma remoção que não foi repetida aparecer em produção (pede a varredura), ou quando a issue de LGPD pedir apagar o objeto e o trecho das citações.

## Em linguagem simples

O Owner pode remover uma conexão inteira ou um arquivo enviado. Se alguma Room usa esse conteúdo, por uma Collection, a remoção é recusada e a tela diz quantas Rooms e Collections o usam, para que ele as desvincule antes. Senão, o conteúdo sai da busca na hora, o sync para, o núcleo de dados apaga os trechos e a credencial deixa de valer; as citações antigas passam a dizer que o documento foi apagado. Nada é apagado de verdade no banco, só marcado. O risco é uma falha de rede no meio: aí a remoção precisa ser repetida para terminar.
