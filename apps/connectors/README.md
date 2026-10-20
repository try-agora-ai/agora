# apps/connectors

O serviço de Connectors (#244, ADR-0044): a sincronização das fontes externas e a fila de upsert que leva cada documento ao Core. Num processo só, o HTTP interno (Hono), que só a API chama, com token, e o worker do Temporal.

- **Banco próprio** `agora_connectors` (ADR-0004), conhecido só por `CONNECTORS_DATABASE_URL`. As migrations ficam em `migrations/` e são aplicadas na partida. Para gerar uma nova depois de mudar `src/db/schema.ts`: `bun run --cwd apps/connectors db:generate --name <nome>`.
- **Fila de upsert:** `POST /v1/upserts` recebe o pedido de upsert do Core (`CoreContract.UpsertDocumentRequest`), grava o payload no armazenamento de objetos e inicia um workflow por documento, na task queue `upsert-queue`, que carrega só ids. `GET /v1/upserts/latest` diz como terminou o último upsert de um documento: `indexed`, `truncated` ou `failed` com o motivo.
- **Notion (#251, ADR-0049):** a API cria o connector de uma Connection do Notion (`PUT /v1/connectors`, com o data source no Core e a credencial no cofre), lista as raízes que a integração vê (`GET /v1/connectors/roots`), grava a seleção (`PUT /v1/connectors/selection`) e lê o estado do sync (`GET /v1/connectors/sync`). A seleção inicia um workflow `notionSyncWorkflow` na task queue `connectors`, que percorre a lista de trabalho em `notion_node`, lote a lote, lê páginas, blocos e linhas pela API pública do Notion (versão em `CONNECTORS_NOTION_VERSION`) com o access token que o cofre entrega (`CONNECTORS_CREDENTIALS_URL`), e põe cada documento na fila de upsert. O sync só termina `synced` depois que a fila levou cada documento ao Core, e a contagem é a do que o Core indexou. A conversão de blocos e propriedades e o cálculo dos parents são derivados do connector da Dust (MIT; a licença está em `LICENSE-DUST`). Depois da carga, o mesmo workflow segue em ciclos (#252): a cada `CONNECTORS_NOTION_CYCLE_INTERVAL_MS` (2 min) pede ao Notion as páginas editadas desde o cursor e devolve à lista de trabalho as que estão dentro da seleção, e a cada `CONNECTORS_NOTION_SWEEP_INTERVAL_MS` (10 min) confere cada documento indexado e tira do Core, direto e fora da fila, o que foi apagado, está na lixeira, saiu da integração ou da seleção.
- **Google Drive (#253, ADR-0050):** o mesmo caminho do Notion para uma Connection `google_drive`. As raízes são as pastas no topo do Meu Drive, as pastas compartilhadas com a conta e os drives compartilhados. A seleção inicia um `driveSyncWorkflow`, que percorre a lista de trabalho em `drive_node`: cada pasta é listada até a última página, Docs são exportados em Markdown, Slides em texto, Sheets lidas aba por aba pela Sheets API e linearizadas pelo Core, PDF, DOCX, PPTX e CSV extraídos pelo Core, MD e TXT lidos aqui. Imagem, áudio, código e arquivos acima de 50 MB não são lidos e contam em `skipped`, por motivo. As APIs ficam em `CONNECTORS_GOOGLE_DRIVE_API_URL` e `CONNECTORS_GOOGLE_SHEETS_API_URL`, com o intervalo mínimo entre chamadas de cada uma. Os tipos, o export e a leitura das abas são derivados do connector da Dust (MIT).
- **Precisa reconectar (#255, ADR-0051):** credencial que o cofre não entrega mais, ou token que o Notion ou o Google recusa, põe o connector em `needs_reconnecting`, com o motivo, e o workflow do sync espera, com a lista de trabalho como está e sem tirar nada do índice; no Notion, os ciclos e a varredura também esperam, sem olhar o Notion nem tirar nada do Core. Quando um Owner reconecta, a API chama `POST /v1/connectors/reconnected`, que autoriza o connector de novo e acorda o workflow (sem o aviso, ele olha o connector de novo a cada hora); o `GET /v1/connectors/sync` diz o estado.
- **Armazenamento de objetos:** o bucket do Railway no staging; aqui, o serviço `s3` do `compose.yaml`, que já cria o bucket `agora-connectors`.

## Subir localmente

O serviço não faz parte do `bun run dev`. Com a infraestrutura de pé (`bun run infra:up`, que inclui o `s3`), o Temporal do compose (`docker compose up -d --wait temporal`) e o Core (`cargo run -p agora-core`, de `rust/`):

```sh
bun run --cwd apps/connectors dev
```

Em desenvolvimento (`NODE_ENV=development`) o serviço cria o próprio banco, se faltar. As variáveis estão na seção "Connectors" do `.env.example`.

## Testes

`bun run --filter @agora/connectors test`. Os bancos de teste saem das migrations deste serviço; o S3 é o do compose (`TEST_S3_URL`), com um bucket por arquivo de teste; o Core, o cofre e o Notion são servidores falsos na borda da rede (`src/testing/fake-core.ts`, `fake-vault.ts` e `fake-notion.ts`, este com as respostas no formato da API pública em `src/testing/notion/`). O Core de verdade entra no `./scripts/smoke-images.sh`.
