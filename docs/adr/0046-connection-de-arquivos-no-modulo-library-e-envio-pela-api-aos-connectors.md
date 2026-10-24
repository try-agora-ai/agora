# ADR-0046: A Connection fica no módulo `library`, a de arquivos nasce no primeiro envio com o data source criado fora da transação, e a API confere o arquivo e o repassa aos Connectors pela porta `LibrarySources`

Status: proposta; emendada (ADR-0058, ADR-0060)
Data: 2026-10-19
Origem: #246; emendado pela #249 (PDF, DOCX, PPTX e CSV) e pela #298 (quem enviou cada arquivo fica nos Connectors, ADR-0058). Aplica o épico #2 ("Decisões já tomadas": só o Owner gerencia a Library; até 50 MB por arquivo e teto de cerca de 2 MB de texto extraído; fila de upsert e arquivos enviados nos Connectors), o ADR-0044 e o ADR-0045.

## Contexto

A #246 é a primeira fonte da Library: o Owner envia um MD ou um TXT, e o texto chega ao Core pela fila de upsert dos Connectors (ADR-0044). Faltava onde a Connection mora, como a Connection de arquivos de cada workspace nasce uma só sem segurar a linha do workspace durante uma chamada ao Core, onde o arquivo é conferido e de onde vem o estado que a lista mostra.

## Decisão

- **Tabela `connection` no módulo `library`** do domínio, ao lado das Collections (ADR-0045): `workspace_id`, tipo (`files`, `notion` ou `google_drive`), nome, `data_source_id` do Core e exclusão lógica (`status`, `removed_at`; ADR-0024). O id público é `connection_…` (ADR-0013).
- **Uma Connection `files` por workspace, criada pelo primeiro arquivo.** Um índice único parcial (`workspace_id` onde `kind = 'files'` e ativa) garante uma só; quem chega depois insere com `ON CONFLICT DO NOTHING` e lê a que ficou. A transação também confere o papel lido no banco, sob a linha do workspace (`FOR SHARE`, ADR-0026).
- **O data source no Core é criado fora da transação**, por `POST /v1/data-sources`, idempotente pelo `external_id`, que é o id público da Connection. A coluna `data_source_id` fica nula até a primeira resposta do Core, e é gravada com `UPDATE … WHERE data_source_id IS NULL`. Duas chamadas ao mesmo tempo recebem o mesmo data source. A porta `LibraryIndex` ganha `ensureDataSource`.
- **A API confere o arquivo antes de repassar:** papel (só Owner, `canManageLibrary`), tamanho (`LIBRARY_UPLOAD_MAX_BYTES`, 50 MB por padrão, também como teto do corpo da requisição) e tipo (`LIBRARY_UPLOAD_TYPES`, `md,txt` por padrão na #246 e os seis tipos desde a #249). O tipo vem da extensão do nome, porque o tipo que o navegador declara varia com o sistema para o mesmo arquivo, e o conteúdo de um arquivo de texto tem de ser UTF-8. Recusas: `forbidden` (403), `payload_too_large` (413) e `file_type_not_supported` (415).
- **Porta `LibrarySources`** (`ports/library-sources.ts`), com o adaptador `adapters/connectors/connectors-library-sources.ts`: `POST /v1/files` em multipart (o arquivo e uma parte `metadata` em JSON, no formato de `ConnectorsContract`) e `GET /v1/files`, com o token da API (`CONNECTORS_URL`, `CONNECTORS_API_TOKEN`, opcionais como os do Core). Os testes usam `FakeLibrarySources`.
- **Os Connectors guardam o arquivo** no armazenamento de objetos, gravam `uploaded_file` e o `document_upsert` na mesma transação, e enfileiram o upsert (ADR-0044). O documento no Core leva o id público do arquivo (`file_…`) como `document_id` e como único `parents`, e o nome como título. O Markdown vira seções pelos títulos ATX; o TXT, uma seção só. `uploaded_file` aponta para o upsert pela chave estrangeira composta `(workspace_id, upsert_id)`, que exige um upsert do mesmo workspace.
- **Os Connectors cortam o texto em 2.000.000 bytes antes de enfileirar** (o teto do épico, o mesmo padrão do Core), no limite de um caractere, e marcam `text_cut` no arquivo; o arquivo guardado no bucket fica inteiro. O corte é o que mantém o upsert abaixo dos 64 MiB de corpo do Core: o JSON escapa um byte de texto em no máximo seis (`\u0001`), então o pior caso fica em cerca de 12 MB, onde 50 MB de aspas passariam de 64 MiB e terminariam `core_refused`. O Core, que recebe o texto já no teto, responde `indexed`, e a lista mostra `truncated` para o arquivo marcado.
- **PDF, DOCX, PPTX e CSV (#249):** a API aceita os seis tipos por padrão (`LIBRARY_UPLOAD_TYPES`), ainda pela extensão; só MD, TXT e CSV precisam ser UTF-8, e imagem, áudio e código seguem recusados com `file_type_not_supported`. Os Connectors pedem o texto ao Core (`POST /v1/extract`, ADR-0042) antes de enfileirar, e `text_cut` passa a valer também quando a extração cortou no teto ou no limite de linhas. Um arquivo que o Core leu sem texto, ou achou quebrado, é guardado e gravado como falhou, com o motivo (`no_extractable_text`, `file_unreadable`) em `extraction_failure_code` e sem upsert (`upsert_id` nulo; uma checagem exige um dos dois), e nada vai à fila. Com o Core fora do ar, os Connectors respondem 503 `unavailable` sem gravar nada, e o Owner envia de novo.
- **O estado vem dos Connectors, não é copiado na API.** A lista da API pede aos Connectors os arquivos da Connection, cada um com o estado do último upsert: `queued`, `indexed`, `truncated` (os Connectors ou o Core cortaram no teto, ADR-0042) ou `failed`.
- **O prefixo `upsert_` e os corpos das rotas dos Connectors** entram em `packages/contracts` (`ConnectorsContract`), como o ADR-0044 deixou pendente para quando a API passasse a chamar o serviço.
- **Observabilidade (ADR-0014):** uma linha de log por arquivo enviado, com workspace, Connection, arquivo, quem enviou, tamanho e tipo; o contador `agora.library.upload.count`, só com o resultado (`accepted`, `forbidden`, `file_too_large`, `file_type_not_supported`). Nunca o nome nem o texto.

## Alternativas rejeitadas

- **Chamar o Core dentro da transação que cria a Connection:** seguraria a linha do workspace durante uma chamada de rede, e toda mudança de pessoas do workspace esperaria por ela.
- **Criar a Connection `files` junto com o workspace:** todo workspace teria um data source vazio no Core, e os workspaces que já existem precisariam de uma migração de dados.
- **Deixar só o Core cortar, ou medir o JSON e cortar só o que passasse de 64 MiB:** o texto acima do teto viajaria inteiro ao Core só para ser descartado lá, e a fila guardaria até 64 MiB por arquivo; cortar no teto do épico deixa o pior caso com folga fixa, sem depender de medir o escape.
- **Guardar o estado de cada arquivo também no banco da API:** duas cópias do mesmo fato, com uma sincronização a manter; a fila dos Connectors já registra como cada upsert terminou.
- **Decidir o tipo pelo `Content-Type` ou pelos primeiros bytes:** o navegador declara `text/markdown`, `text/x-markdown` ou `application/octet-stream` para o mesmo `.md`, e texto puro não tem assinatura; a extensão mais a conferência de UTF-8 bastam para MD e TXT. Para PDF e Office (#249), conferir a assinatura na API recusaria o arquivo quebrado antes da lista; deixá-lo chegar ao Core faz ele aparecer como falhou, com o motivo, que é o que o Owner precisa ver.
- **Guardar a falha da extração como um upsert que já nasce falho (#249):** o upsert é a viagem de um texto ao Core, e esse arquivo não tem texto nem payload; a falha é do arquivo.
- **Mandar o arquivo direto do navegador aos Connectors ou ao bucket:** o serviço deixaria de ser só interno (ADR-0044), e a permissão teria de ser decidida fora do `policy`.

## Consequências

- Mais fácil: a #251 e a #253 criam as Connections de Notion e Drive na mesma tabela, com o mesmo caminho para o data source; a tela (#257) lista os arquivos com o estado pronto.
- Mais difícil: a lista de arquivos depende dos Connectors no ar; sem eles, a rota falha em vez de mostrar uma lista velha.
- O arquivo inteiro passa pela memória da API e dos Connectors (até 50 MB por envio). Envio em partes ou direto ao bucket fica para quando o limite crescer.
- Proibido: nome ou texto de arquivo em log, span ou métrica; decidir quem envia fora de `canManageLibrary`; criar a Connection `files` sem o índice único; enfileirar o texto de um arquivo sem o corte no teto.

## Como é conferido

- `apps/api/src/routes/library-files.routes.int.test.ts`: o Owner envia e o arquivo aparece na lista; o member é recusado e nada chega aos Connectors; tamanho, tipo fora da lista, tipo fora da configuração e bytes que não são UTF-8 recusados com o código; indexado e cortado na lista; outro workspace não lista; nome e texto fora do log; PDF, DOCX, PPTX e CSV aceitos com o tipo; imagem, áudio, código e CSV que não é UTF-8 recusados (#249).
- `apps/connectors/src/http/files.int.test.ts`: um TXT de 34 MiB de aspas, de barras, de caracteres de controle e de `€` chega ao Core cortado no teto, sem partir um caractere, e aparece cortado; um arquivo não é gravado contra o upsert de outro workspace; um PDF vai à extração com os bytes intactos e as seções dela vão à fila; um CSV cortado pela extração aparece cortado; um PDF sem texto e um arquivo quebrado aparecem como falhou, com o motivo, sem nada na fila; o Core fora do ar recusa sem gravar; texto extraído e nome fora do log (#249).
- `packages/domain/src/modules/library/library-files.int.test.ts`: member em chamada direta, Owner rebaixado com a sessão de antes e cinco envios simultâneos sem a Connection, com barreira na linha do workspace (uma Connection, um data source).
- `adapters/connectors/connectors-library-sources.adapter.int.test.ts` e `adapters/core/core-library-index.adapter.int.test.ts`, contra serviços falsos na rede; `apps/connectors/src/http/files.int.test.ts`, com o S3 local; `apps/connectors/src/files/sections.unit.test.ts`; `packages/telemetry/src/library-metrics.unit.test.ts`; `apps/api/src/config.unit.test.ts`.
- `./scripts/smoke-images.sh`: um MD enviado aos Connectors é indexado e achado pela busca do Core com o filtro do data source; um TXT acima do teto aparece indexado e cortado; um PDF é extraído pelo Core, indexado e achado por uma frase dele, e um PDF só de imagem aparece como falhou, `no_extractable_text` (#249).

## Quando rever

Quando o limite por arquivo crescer a ponto de pesar na memória, quando a #249 trouxer tipos que pedem conferência pelo conteúdo, ou quando a lista de arquivos precisar abrir com os Connectors fora do ar.

## Em linguagem simples

O Owner envia um arquivo de texto à Library. O Ágora confere quem enviou, o tamanho e o tipo, e só então passa o arquivo ao serviço que leva documentos à busca. O primeiro arquivo cria, uma vez só, a ligação "Arquivos" do workspace e o espaço dela no núcleo de busca. A lista mostra cada arquivo com o estado: na fila, indexado, indexado mas cortado por ser grande demais, ou falhou. O custo é que a lista depende desse serviço no ar; o risco, um arquivo grande ocupar memória enquanto passa.
