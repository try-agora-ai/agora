# ADR-0044: Os Connectors são um serviço TypeScript com banco próprio, a fila de upsert é um workflow do Temporal por documento com o payload no armazenamento de objetos, e as fontes entram por OAuth de um Owner e por varredura

Status: proposta
Data: 2026-10-18
Origem: #244. Aplica as decisões de engenharia do épico #2 ("Decisões já tomadas"), o ADR-0004 e o DEC-053. Emendado pela #247 (2026-10-19): o fluxo OAuth com que um Owner conecta uma fonte e o `state` contra CSRF.

## Contexto

O épico 2 traz documentos do Notion, do Drive e de arquivos enviados até o Core (ADR-0042), que os divide, gera embeddings e indexa. Entre a leitura da fonte e o Core é preciso controlar a vazão, repetir quando o Core falha e não deixar o texto dos clientes no histórico do Temporal Cloud (DEC-053). O `apps/connectors/README.md` já reservava o lugar: outro serviço, outro banco. Faltava escolher a forma do serviço, da fila, do armazenamento e de como as fontes são lidas.

## Decisão

- **Serviço `apps/connectors` (`@agora/connectors`), em TypeScript no Node 24**, num processo só: o HTTP interno (Hono) e o worker do Temporal. Configuração validada na partida (`src/config.ts`), todos os problemas de uma vez, pelo nome da variável e nunca pelo valor.
- **Banco próprio `agora_connectors` (ADR-0004).** A configuração só conhece `CONNECTORS_DATABASE_URL`; não há variável do banco da API. O schema é do pacote (`src/db/schema.ts`, Drizzle), o SQL gerado fica em `apps/connectors/migrations`, e o aplicador do projeto (ADR-0003, pelo subcaminho `@agora/domain/migrate`) roda na partida, como no Core (ADR-0042), sob a trava dele. Do `@agora/domain` o serviço usa só o que é de plataforma (`/logger`, `/migrate`, `/ids`, `/testing`); o Biome barra a raiz do pacote, que é o domínio da API.
- **HTTP interno autenticado por um token** (`CONNECTORS_API_TOKEN`, de no mínimo 32 caracteres, comparado em tempo constante). Só a API chama. `GET /health` é aberta; `/v1/*` exige o token na borda do sub-roteador. Os corpos estão na forma do Core (snake_case), porque o documento que a API entrega é encaminhado ao Core como está: `POST /v1/upserts` recebe o `UpsertDocumentRequest` do `CoreContract` e responde 202; `GET /v1/upserts/latest` diz como terminou o último upsert de um documento, no workspace dele.
- **Fila de upsert: um workflow do Temporal por documento** (`upsertDocumentWorkflow`, na task queue `upsert-queue`). Quem enfileira grava o payload (o pedido de upsert do Core, inteiro) no armazenamento de objetos, grava a linha em `document_upsert` e inicia o workflow com o id `upsert_<uuid>` e a política que recusa id repetido. O workflow recebe só ids e a política de novas tentativas; a activity lê o payload e chama o Core. O texto e o título nunca entram no histórico.
- **Novas tentativas:** só a falha passageira do Core (5xx, rede, prazo, 429) é repetida, com espera que dobra a partir de 2 s até 5 min, em até 10 tentativas (valores iniciais, a calibrar, por variável). Recusa do Core (401, 400, data source que não existe) termina o upsert como `failed` na primeira tentativa. A vazão é o limite de activities simultâneas do worker (`CONNECTORS_UPSERT_CONCURRENCY`, 4).
- **Idempotência:** a activity que encontra o upsert já terminado devolve o que foi gravado sem chamar o Core; a resposta perdida de uma tentativa que gravou é coberta pela idempotência do Core (hash do texto, ADR-0042). A passagem a um estado final é um `UPDATE … WHERE status = 'queued'`, e só quem a fez conta a métrica.
- **Resultado por documento:** `indexed`, `truncated` (o Core cortou no teto e devolveu `truncated`) ou `failed` com o código do motivo, com o número de tentativas e os bytes que o Core guardou. Nunca o texto, o título nem a mensagem do Core, que pode citar o documento.
- **Armazenamento de objetos atrás da porta `BlobStore`**, com o adaptador S3 (`@aws-sdk/client-s3`, só em `src/adapters`). No staging, o bucket do Railway; aqui e no CI, o gateway S3 da Versity (`versity/versitygw`, Apache 2.0) sobre uma pasta, com digest fixo no `compose.yaml`. Só os Connectors falam com o armazenamento.
- **As fontes (#251, #253):** OAuth de um Owner, com uma credencial por workspace, guardada no cofre; mudanças e exclusões descobertas por varredura periódica, sem webhook; os arquivos enviados (#246) também moram nos Connectors e no mesmo armazenamento.
- **Conectar uma fonte por OAuth (#247), como na Dust:** a API tem a sessão e decide a permissão; o cofre (ADR-0043) é o único que conhece o client secret, monta o endereço de autorização, troca o código e renova o token. Os Connectors nunca veem o fluxo: recebem do cofre o access token, já renovado.
  - **Início** (`POST /library/connections/start`, só Owner, `canManageLibrary` com o papel lido no banco sob a linha do workspace): a API sorteia o `state` (32 bytes, base64url), grava só o SHA-256 dele em `oauth_state`, ligado à pessoa, ao workspace e ao provedor, com 10 minutos de validade, e pede ao cofre o endereço, depois de fechar a transação. O Google pede `drive.readonly`, `access_type=offline` e `prompt=consent`; o Notion, a integração pública (`owner=user`).
  - **Retorno** (`GET /library/connections/callback`, na sessão de quem volta): o `state` é consumido por um `UPDATE … WHERE` com pessoa, workspace, hash, `consumed_at IS NULL` e `expires_at > agora`, que devolve o provedor. Desconhecido, vencido, já usado ou de outra pessoa dá `oauth_state_invalid` e não cria nada; a recusa no provedor (`error=access_denied`) é lida só depois do `state` válido. Então o cofre troca o código, fora de transação, e guarda os tokens como a credencial da Connection nova, cujo id a API sorteia antes; só depois a API grava a Connection (`notion` ou `google_drive`) com `connected_by`, `connected_at`, a conta conectada e o id da credencial. O navegador volta à tela `/library/connections` da web, com `connected=<id>` ou `error=<código>`, nunca com JSON.
  - **Observabilidade:** uma linha de log no início e uma no retorno, por provedor e resultado, com workspace e Connection; nunca o `state`, o código ou um token. A linha de cada requisição já não leva a query.
- **Telemetria** por OTLP como `agora-connectors` (ADR-0033): span por requisição HTTP (método, padrão da rota, status), os spans do workflow e da activity pelo interceptor do Temporal, e as métricas `agora.upsert.count`, `agora.upsert.attempts` e `agora.upsert.queue.duration`, todas só pelo estado final.
- **Imagem** `apps/connectors/Dockerfile`, como a do worker de runs: Debian slim, workflows empacotados no build, e no `node_modules` só o `@temporalio/*` e o `pg`.

## Alternativas rejeitadas

- **O documento no input do workflow:** o texto dos clientes ficaria no histórico do Temporal Cloud, que guarda e replica tudo (DEC-053).
- **Uma fila própria no Postgres ou no Valkey:** novas tentativas, espera crescente e visibilidade já vêm do Temporal, que o projeto usa (ADR-0034).
- **Um workflow só que recebe os documentos por sinal:** o histórico dele cresce com cada documento e uma falha para a fila inteira; um workflow por documento falha sozinho.
- **MinIO como servidor S3 local:** a MinIO deixou de publicar as imagens da edição comunitária em 2025. O SeaweedFS e o Garage pedem configuração de topologia, e o LocalStack emula a AWS inteira para servir só o S3. O gateway da Versity é um binário só, sem configuração além das credenciais.
- **Migrations como passo à parte, como na API:** mais um serviço para orquestrar no deploy; o aplicador já trava contra duas réplicas (a mesma razão do ADR-0042).
- **Webhook do Notion para exclusões:** pede um endereço público e assinatura por integração, e a varredura já é necessária para o que some sem aviso.
- **HTTP e worker em processos separados:** dobra a imagem e o deploy antes de haver carga que peça escalar um sem o outro.
- **O `state` num cookie assinado, sem tabela (#247):** o uso único exigiria guardar os consumidos de qualquer forma, e o cookie de terceiros do retorno depende do `SameSite`; a linha com o hash dá uso único por um `UPDATE` condicional e liga o `state` à pessoa do lado do servidor.
- **O cofre recebendo o retorno do provedor direto (#247):** ele teria de conhecer a sessão e a permissão, que são da API, e ficaria exposto à internet.
- **O cofre devolvendo os tokens para a API gravá-los:** o token passaria por um serviço que não precisa dele (ADR-0043: a API nunca lê token).

## Consequências

- Mais fácil: a API e as fontes só enfileiram; o Core fora do ar só atrasa a indexação, sem perder documento.
- Mais difícil: o payload fica no bucket depois do upsert, até haver regra de ciclo de vida (pendente); trocar a forma do pedido do Core exige que os payloads antigos ainda na fila continuem válidos.
- Proibido: texto, título ou mensagem do Core em log, span, métrica ou na tabela; o documento no input do workflow; o banco de outro serviço na configuração dos Connectors.
- Pendente: a task queue `connectors` nasce com o primeiro workflow de sincronização (#251); o prefixo `upsert` entra em `packages/contracts` quando o id de um upsert cruzar para outro serviço; subir o serviço no staging (#256).

## Como é conferido

- `apps/connectors/src/workflows/upsert-document.wf.test.ts`, no ambiente de teste do Temporal, com o S3 local e um Core falso na borda da rede: o documento chega ao Core e o histórico não tem a palavra-canário do texto nem do título; com o Core falhando duas vezes, o documento é gravado uma vez, na terceira tentativa; o corte do Core fica registrado como `truncated`; recusa e Core fora até a última tentativa terminam `failed` com o motivo; o resultado só é lido no próprio workspace; o mesmo upsert lançado de novo não chama o Core.
- `src/adapters/s3-blob-store.adapter.int.test.ts` contra o servidor local; `src/http/app.int.test.ts` (rota sem o token, com outro token ou sem o esquema recusada); `src/config.unit.test.ts` (só o próprio banco); `packages/telemetry/src/upsert-metrics.unit.test.ts`.
- O fluxo OAuth (#247): `packages/domain/src/modules/library/connect-source.int.test.ts` (o `state` de outra pessoa, de outro workspace, desconhecido, já usado e vencido recusado sem criar nada; o prazo de 10 minutos; o member recusado; a recusa no provedor e o código recusado; Notion e Drive com quem conectou, a data e a conta; só o hash no banco; log sem `state` nem código), `oauth-state.unit.test.ts`, `apps/api/src/routes/library-connections.routes.int.test.ts` (o mesmo pela rota, com o redirecionamento à web) e `adapters/credentials/vault-connection-credentials.adapter.int.test.ts`; os testes do cofre estão no ADR-0043.
- `./scripts/smoke-images.sh`: a imagem recusa partir sem `CONNECTORS_DATABASE_URL` mesmo com o banco da API, sobe duas vezes no mesmo banco, recusa a chamada sem token, leva um documento ao Core de verdade, onde a busca o encontra, e exporta o span do workflow.
- `bun run check:deps` e o Biome: a lista do pacote, a raiz de `@agora/domain` e o SDK do S3 fora dos adaptadores barrados.

## Quando rever

Quando a carga pedir escalar o HTTP e o worker em separado, quando a ordem entre upserts do mesmo documento importar (a fila não a garante, como na Dust), ou quando o custo do bucket pedir apagar o payload ao fim do upsert.

## Em linguagem simples

Os Connectors são a parte do Ágora que traz os documentos das ferramentas dos clientes para a busca. Para ligar o Notion ou o Drive, o Owner é levado à tela de autorização do serviço e volta ao Ágora com um bilhete de uso único, que só vale para quem o pediu e por dez minutos; as senhas de acesso que o serviço dá ficam guardadas no cofre, e nem a API as vê. Cada documento entra numa fila: o texto vai para um depósito de arquivos, e só um número de referência passa pelo sistema que organiza as tarefas, para o texto não ficar guardado lá. Se o núcleo de busca estiver fora do ar, a fila tenta de novo, esperando cada vez mais, e registra no fim se o documento entrou inteiro, entrou cortado por ser grande demais, ou falhou, e por quê. O custo é mais um serviço e mais um depósito para manter; o risco é o depósito crescer com documentos já indexados até haver uma regra para apagá-los.
