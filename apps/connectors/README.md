# apps/connectors

O serviço de Connectors (#244, ADR-0044): a sincronização das fontes externas e a fila de upsert que leva cada documento ao Core. Num processo só, o HTTP interno (Hono), que só a API chama, com token, e o worker do Temporal.

- **Banco próprio** `agora_connectors` (ADR-0004), conhecido só por `CONNECTORS_DATABASE_URL`. As migrations ficam em `migrations/` e são aplicadas na partida. Para gerar uma nova depois de mudar `src/db/schema.ts`: `bun run --cwd apps/connectors db:generate --name <nome>`.
- **Fila de upsert:** `POST /v1/upserts` recebe o pedido de upsert do Core (`CoreContract.UpsertDocumentRequest`), grava o payload no armazenamento de objetos e inicia um workflow por documento, na task queue `upsert-queue`, que carrega só ids. `GET /v1/upserts/latest` diz como terminou o último upsert de um documento: `indexed`, `truncated` ou `failed` com o motivo.
- **Armazenamento de objetos:** o bucket do Railway no staging; aqui, o serviço `s3` do `compose.yaml`, que já cria o bucket `agora-connectors`.

## Subir localmente

O serviço não faz parte do `bun run dev`. Com a infraestrutura de pé (`bun run infra:up`, que inclui o `s3`), o Temporal do compose (`docker compose up -d --wait temporal`) e o Core (`cargo run -p agora-core`, de `rust/`):

```sh
bun run --cwd apps/connectors dev
```

Em desenvolvimento (`NODE_ENV=development`) o serviço cria o próprio banco, se faltar. As variáveis estão na seção "Connectors" do `.env.example`.

## Testes

`bun run --filter @agora/connectors test`. Os bancos de teste saem das migrations deste serviço; o S3 é o do compose (`TEST_S3_URL`), com um bucket por arquivo de teste; o Core é um servidor falso na borda da rede (`src/testing/fake-core.ts`). O Core de verdade entra no `./scripts/smoke-images.sh`.
