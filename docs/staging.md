# Staging no Railway

O `staging` é o ambiente em que os fundadores fazem QA antes da produção (#141). Fica no projeto `agora` do Railway, em US East (Virginia), o destino de produção do [ADR-0021](adr/0021-railway-production-hosting.md), e responde em `https://staging.tryagora.ai`. Este roteiro diz como o ambiente é montado e como operá-lo. A montagem da Library foi verificada pelo orquestrador em 2026-10-29 na [#256](https://github.com/try-agora-ai/agora/issues/256#issuecomment-6510354509). As fontes da escolha do Railway estão em [`research/railway-hosting.md`](research/railway-hosting.md); os preços abaixo foram conferidos em 2026-10-29.

O código não sabe que roda no Railway (ADR-0021): nada em `apps/`, `packages/` ou `rust/` menciona o fornecedor, e o repositório não tem arquivo de configuração dele. Tudo o que é do Railway mora no próprio Railway e neste documento; a exceção é `scripts/staging-rust.mjs`, a ferramenta de operação do ADR-0099, fora de `apps/` e `packages/`.

## Peças

| Serviço | Origem | Domínio público | Dorme sem uso |
| --- | --- | --- | --- |
| `web` | Este repositório, `apps/web/Dockerfile` | Sim: `staging.tryagora.ai`, porta 8080 | Sim |
| `api` | Este repositório, `apps/api/Dockerfile` | Não: a web encaminha `/api` pela rede privada | Sim, se o Railway conseguir (ver "Dormir") |
| `run-worker` | Este repositório, `apps/run-worker/Dockerfile`; workers no Temporal Cloud | Não | Não: long-poll no Temporal |
| `core` | `rust/crates/core/Dockerfile`, porta 3100; banco `agora_core` | Não | Sim |
| `credentials` | `rust/crates/credentials/Dockerfile`, porta 3200; banco `agora_credentials` | Não | Sim |
| `connectors` | `apps/connectors/Dockerfile`, porta 3300; banco `agora_connectors`; workers no Temporal Cloud | Não | Não: long-poll no Temporal |
| `call-bridge` *(a criar na #1219)* | `apps/call-bridge/Dockerfile`; sem porta, sem banco ([ADR-0140](adr/0140-bridge-de-voz-da-call.md)); uma instância só | Não | Não: pergunta à `api` as calls a cada 2 s |
| `meeting-gateway` *(a criar; fora da #1243)* | `apps/meeting-gateway/Dockerfile`; sem porta, sem banco ([ADR-0144](adr/0144-gateway-de-reuniao-pede-trabalho-a-api.md)); uma reunião por réplica, cada réplica com 1 a 2 vCPU e cerca de 2 GB (um Chrome com janela sob Xvfb) | Não | Não: réplica livre pergunta à `api` por uma reunião a cada 2 s |
| `Postgres` | PostgreSQL 18 com a extensão pgvector (os vetores do Core, [ADR-0128](adr/0128-busca-vetorial-do-core-em-pgvector.md)): imagem do template oficial do Railway (`ghcr.io/railwayapp-templates/postgres-ssl:18`, com `vector` 0.8.7 em 2026-11-17), com o volume dele | Não | Não |
| `valkey` | Imagem `valkey/valkey:9.1` com volume em `/data` (ADR-0017) | Não | Não |
| `llm-gateway` *(a criar, #1225)* | Imagem `ghcr.io/eliasbiondo/antirion@sha256:d4617950bd053770b93892f733932924f61d56a92acd67012dbeb0d36994db90` (Antirion v0.1.1, [ADR-0141](adr/0141-gateway-de-llm-auto-hospedado.md)), com volume em `/var/lib/antirion`; dados na porta 8080, console e Admin API na 8081 | Só o console (8081), para o fundador; os dados (8080) só pela rede privada | Não |

O bucket `connectors` é do Railway e usa seu endpoint S3 e as variáveis `CONNECTORS_S3_*`; não participa da rede privada dos containers (ADR-0021). O Temporal Cloud é externo ao Railway: os workers `upsert-queue` e `connectors` executam no serviço `connectors`, e os de runs no `run-worker`. Só a `web` tem domínio público; API, Core, cofre e Connectors se comunicam pela rede privada.

O sono automático dos bancos fica desligado. Isso é diferente do desligamento explícito de todo o staging, incluindo os bancos, quando ninguém o usa (ver "Operação").

### Calls desligadas no lançamento

Desde a #1214 ([ADR-0138](adr/0138-call-interna-na-room-por-livekit.md)), a call é interna na Room, por LiveKit, e só existe com `LIVEKIT_URL`, `LIVEKIT_API_KEY` e `LIVEKIT_API_SECRET` na `api`: sem elas, as rotas de call respondem 404 e a Room não mostra nada de call. Com elas, um admin da Room inicia a call ("Start call") e cada membro ativo entra e sai pela faixa da call (#1215), com `CALL_MEDIA_URL` na `web`.

A call numa reunião externa (Google Meet, Zoom, Teams) passa pelo gateway de reunião ([ADR-0143](adr/0143-agent-em-reuniao-externa-pelo-gateway-de-reuniao.md), épico #1228). O serviço `apps/meeting-gateway` existe desde a #1243 ([ADR-0144](adr/0144-gateway-de-reuniao-pede-trabalho-a-api.md)), mas não está no Railway: sem `MEETING_GATEWAY_TOKEN` na `api`, ela responde 404 ao início de uma call com link de reunião e às rotas `/internal/meeting-gateway`. Para ligar: crie o serviço `meeting-gateway` com as variáveis da tabela abaixo, o mesmo `MEETING_GATEWAY_TOKEN` nos dois lados, e uma réplica por reunião simultânea que se queira aceitar. A prova ao vivo no Meet é com o fundador, no staging. O bot do Attendee ([ADR-0118](adr/0118-meet-call-is-a-room-meeting-bot-behind-a-port.md), substituído) saiu do código na #1230, com `docker/attendee`, o script `calls:up` e as variáveis `MEETING_BOT_*`. Os serviços `attendee` e `attendee-bots` e essas variáveis, se ainda existirem no Railway, são removidos pelo orquestrador; a lista está na #1230. O Email Worker dos convites (`infra/cloudflare/calendar-invites`) continua no repositório, sem deploy.

## Build e deploy

- **Imagem por serviço.** `web`, `api`, `run-worker`, `connectors` e `call-bridge` constroem a partir da raiz do repositório, com Root Directory `/` e `RAILWAY_DOCKERFILE_PATH` apontando para `apps/<serviço>/Dockerfile`. Os dois serviços Rust usam contexto `rust/`.
- **Origem:** `web`, `api`, `run-worker` e `connectors` continuam com deploy automático da branch `development` no GitHub. O `call-bridge` recebe a mesma origem quando for criado (pendente na #1219, roteiro na issue). O "Wait for CI" está desligado nos serviços ligados ao GitHub, conforme o registro de 2026-10-20 na #256. O GitHub Actions está suspenso por cobrança desde 2026-10-16; a verificação completa antes do merge fica com o CI local ([DEVELOPMENT.md](DEVELOPMENT.md#antes-do-merge)).
- **Core e Credentials (#600, [ADR-0099](adr/0099-rust-services-reach-staging-through-the-github-trigger.md)).** Deploy automático da `development` desde 2026-11-18; veja a seção ["Core e Credentials"](#core-e-credentials).
- **Watch paths** (opcional, para não reconstruir à toa): `web` observa `apps/web/**`, `packages/contracts/**`, `apps/api/**` (a web compila contra o tipo da API), `package.json` e `bun.lock`; `api` observa `apps/api/**`, `packages/**`, `package.json` e `bun.lock`; `call-bridge` observa `apps/call-bridge/**`, `packages/**`, `package.json` e `bun.lock`; `core` e `credentials` observam `rust/**`.
- **Migrations antes de cada deploy da API.** O Pre-deploy Command do serviço `api` é `node dist/migrate.mjs`, o comando de migrations embutido na imagem (`MIGRATIONS_DIR` já vem dela). Ele roda num contêiner à parte, com as variáveis e a rede privada do serviço, entre o build e a troca de versão. Se falhar, a versão nova não sobe e a anterior continua no ar. Rodar duas vezes não faz nada (ADR-0003). O comando não cria o banco (#28): se `agora_api` não existir, ele sai com código 1 e o log mostra `migrations refused to run` com o nome do banco; crie-o como no passo 2 de "Montar do zero" e faça "Redeploy". Não acrescente `--create-database` ao Pre-deploy Command: com ele, um nome errado em `API_DATABASE_URL` criaria um banco vazio e a API subiria sem dado nenhum. O comando também sai com código 1, com `migrations refused to run` e o arquivo no log, sem aplicar nada (#29), quando a pasta da imagem e a tabela `agora_migrations` não combinam: uma migration pendente com nome anterior à última aplicada, uma aplicada que não está mais na imagem, um arquivo aplicado que foi editado, ou nenhum `.sql` em `MIGRATIONS_DIR`. Nenhum desses casos se resolve com "Redeploy": corrija o arquivo no repositório (README, seção "Migrations") e publique de novo.

### Core e Credentials

**Estado em 2026-11-18: o gatilho está ligado** ([registro na #600](https://github.com/try-agora-ai/agora/issues/600)). No painel, só no ambiente `staging`, os dois serviços receberam Source no repositório `try-agora-ai/agora`, branch `development`, com "Auto deploys when pushed to GitHub" ligado; o Root Directory `rust`, o `dockerfilePath` (`crates/<serviço>/Dockerfile`) e o `watchPatterns: ['rust/**']` continuam os mesmos. O painel listou só os 4 itens de repositório e branch, nada da produção, e o `drift` respondeu que os dois rodam o `rust/` da `development`. Falta a #600 registrar o próximo merge em `rust/crates/core` chegando ao Core sem passo manual.

O passo foi feito pelo painel porque `railway environment edit --service-config` respondeu "No changes to apply" no Root Directory e na origem, e `railway service source connect` avisa que cria gatilhos nos ambientes correspondentes, o que não pode alcançar a produção. O contexto de build `rust/` é o mesmo do `docker build` do [DEVELOPMENT.md](DEVELOPMENT.md); os Dockerfiles não têm cache mount, para não precisar do id do serviço.

**Por que o upload antigo não publicava.** Com `--path-as-root` a partir de `rust/`, o pacote não tem caminho `rust/…`, então `rust/**` não casa e o deploy termina `SKIPPED` ("No changes to watched files"). O `--detach` escondia isso. Foi assim em 11-01 e em 11-05, e o cofre ficou 7 dias atrás da API. `~/.config/agora/rw256/deploy-rust.sh` está obsoleto.

| Tarefa | Comando |
| --- | --- |
| Publicar um commit à mão, para repetir ou corrigir | `bun run staging:rust deploy <core\|credentials> [commit]`. Exige o Root Directory `rust`: o pacote leva `rust/…`, a mesma forma do repositório, e sem ele o deploy termina `FAILED` por não achar o Dockerfile. Aguarda o estado final e mantém 60 s de observação, para pegar uma imagem que cai logo depois de subir |
| Conferir se o que roda é o `rust/` da `development` | `bun run staging:rust drift`. Compara a árvore `rust/`, não o commit, porque um merge fora de `rust/` não muda o que esses serviços rodam |

Os dois saem com 0 só no caso confirmado, com 1 em `SKIPPED`, `FAILED`, `CRASHED`, `REMOVED`, tempo limite ou divergência (inclusive com o staging desligado: a mensagem diz) e com 2 em argumento recusado. Nada agenda o `drift` por enquanto: rode-o ao ligar o staging para QA.

**Ordem.** O gatilho não ordena os serviços: um merge que muda `rust/` e `apps/` constrói tudo em paralelo, e o Rust costuma terminar depois. Mudança que quebra contrato vai em dois pull requests, o Rust primeiro.

**Rollback não atravessa migration.** Core e Credentials aplicam migrations na partida, e uma imagem antiga deve recusar subir diante de uma migration que não conhece (inferido do sqlx; não ensaiado). Depois de uma migration nova, "Rollback" no painel deixa de ser saída: publique a correção adiante.

Core e Credentials aplicam suas migrations embutidas na partida; Connectors aplica as de `apps/connectors/migrations` na partida, antes dos workers (ADR-0042). Os três bancos precisam existir antes. Publique o Core antes dos Connectors: a versão antiga do Core recusa o campo `version` dos upserts (#288). Depois de restaurar o banco dos Connectors, ajuste com `setval` a sequence `core_write_version` acima da maior versão guardada no Core (ADR-0044).

## Variáveis

Só os nomes. Os valores ficam nas variáveis do Railway e em lugar nenhum do repositório. `${{…}}` é a referência do Railway a outro serviço.

| Serviço | Variável | Valor |
| --- | --- | --- |
| `api`, `run-worker` | `API_DATABASE_URL` | Banco `agora_api`, compartilhado pelos dois processos do mesmo serviço de dados (ADR-0004) |
| `api`, `run-worker` | `REDIS_URL` | `redis://default:${{valkey.VALKEY_PASSWORD}}@${{valkey.RAILWAY_PRIVATE_DOMAIN}}:6379` |
| `api` | `BETTER_AUTH_URL` | `https://staging.tryagora.ai/api/auth` |
| `api` | `BETTER_AUTH_SECRET` | Gerado só para o staging: `openssl rand -base64 32` |
| `api` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | Clients próprios do staging, com os retornos `https://staging.tryagora.ai/api/auth/callback/google` e `…/callback/microsoft` |
| `api` | `NODE_ENV` | `production` (a imagem já define; `staging` impede a partida) |
| `api`, `run-worker` | `RESEND_API_KEY` | Chave do Resend só de envio ("Sending access"), restrita ao domínio `tryagora.ai`, a mesma nos dois serviços. Sem ela a API não sobe (ADR-0032); o Run Worker sobe, mas os avisos de créditos (ADR-0160) só vão para o log |
| `api`, `run-worker` | `SIGN_UP`, `BILLING_ENFORCEMENT` | O mesmo par nos dois serviços ([ADR-0173](adr/0173-cadastro-aberto-com-um-trial-por-caixa-de-email.md)): `invite`/`off` mantém o cadastro por convite; para testar o cadastro aberto, `open`/`on` nos dois. **`SIGN_UP` é obrigatória no run worker**: com `NODE_ENV=production`, o padrão da imagem, ele não sobe sem ela (#1436), e nenhum dos dois sobe com `open` e o enforcement desligado. Defina as duas como variáveis compartilhadas pelos dois serviços, para não divergirem (ADR-0173). Ligar é decisão do fundador |
| `api` | `SIGN_UP_DAILY_LIMIT_PER_IP`, `SIGN_UP_DAILY_LIMIT` | Com `SIGN_UP=open`, as cotas diárias por endereço de rede (5) e de todos juntos (200). Atrás do Cloudflare e do Railway, o endereço que o nginx vê é o do proxy, e todos dividem a cota por IP até a #1425; suba `SIGN_UP_DAILY_LIMIT_PER_IP` no staging enquanto isso |
| `api`, `run-worker` | `RESEND_FROM` | `Ágora <no-reply@tryagora.ai>` |
| `api` | `FEEDBACK_EMAIL_TO` | Endereço do time que recebe o feedback do menu de perfil (#1232). Sem ele, "Send feedback" não aparece |
| `api`, `run-worker` | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Par VAPID das notificações do navegador (ADR-0124), o mesmo nos dois serviços: `bunx web-push generate-vapid-keys`; contato `mailto:support@tryagora.ai`. Sem o par, nenhuma notificação sai |
| `api` | `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | A call interna na Room ([ADR-0138](adr/0138-call-interna-na-room-por-livekit.md)): o endereço `wss://…` do projeto `agora-staging` do LiveKit Cloud e uma chave de API dele. As três ou nenhuma; sem elas, as rotas de call respondem 404. O webhook do LiveKit vai para a `api` em `/internal/call-media/webhooks` e é assinado com a mesma chave, sem segredo próprio. Como a `api` não tem domínio público, o endereço cadastrado no projeto do LiveKit Cloud é o da `web`, que encaminha essa rota, e só ela, das internas (ver "Rotas internas da `api`"): `https://staging.tryagora.ai/api/internal/call-media/webhooks` (conferido pelo proxy local da web na #1219) |
| `api`, `call-bridge` | `CALL_BRIDGE_TOKEN` | O bridge de voz da call ([ADR-0140](adr/0140-bridge-de-voz-da-call.md)): o mesmo valor, de 32 caracteres ou mais, nos dois serviços. Na `api`, só junto com as `LIVEKIT_*`; sem ele, as rotas `/internal/call-bridge/…` respondem 404 e os agents de uma call interna ficam fora dela |
| `call-bridge` | `CALL_BRIDGE_API_URL`, `OPENAI_API_KEY`; opcionais `CALL_TRANSCRIPTION_MODEL` (`gpt-live-transcribe`), `CALL_LANGUAGES` (`pt,en`), `CALL_SPEECH_MODEL` (`gpt-realtime-2.1-mini`), `CALL_SPEECH_VOICES` (`marin,cedar`, uma por agent da call, #1217), `CALL_VOICE_SESSION` (`off`; `on` liga a voz fala-a-fala, #1218, ADR-0139), `CALL_VOICE_SESSION_MODEL` (`gpt-live-1`), `CALL_VOICE_SESSION_VOICES` (`marin,cedar`), `CALL_VOICE_SESSION_ACK_DELAY_MS`, `CALL_VOICE_SESSION_ACKNOWLEDGE` (`off`; `on` deixa ouvir a confirmação curta do modelo, fora do log da Room, decisão do fundador), `CALL_BRIDGE_POLL_MS` (2000), `LOG_LEVEL` | O endereço privado da `api` (`http://${{api.RAILWAY_PRIVATE_DOMAIN}}:3000`, o mesmo de `API_ORIGIN` da `web`) e a chave da OpenAI para a transcrição; o bridge não tem chave do LiveKit, os tokens de agent vêm da `api` |
| `api`, `meeting-gateway` | `MEETING_GATEWAY_TOKEN` | O gateway de reunião ([ADR-0144](adr/0144-gateway-de-reuniao-pede-trabalho-a-api.md)): o mesmo valor, de 32 caracteres ou mais, nos dois serviços. Na `api`, só vale com a mídia da call (`LIVEKIT_*`); sem ele, a call com link de reunião responde 404. |
| `meeting-gateway` | `MEETING_GATEWAY_API_URL` (o endereço interno da `api`); opcionais `MEETING_GATEWAY_POLL_MS` (`2000`), `MEETING_GATEWAY_MAX_MINUTES` (`180`, o teto de uma reunião), `MEETING_GATEWAY_PROFILE_DIR` (a pasta temporária do sistema; o perfil de cada reunião é criado ali e apagado no fim), `MEETING_GATEWAY_CHROME_PATH` (outro navegador; o padrão é o Google Chrome da imagem) e `MEETING_GATEWAY_CHROME_NO_SANDBOX` (`false`; `true` só onde o contêiner não deixa o Chrome usar o próprio sandbox, como no Docker padrão do spike #1229). Sem chave da OpenAI nem do LiveKit: o token do canal vem da `api`, por reunião. |
| `run-worker` | `CALLS` | `on` onde a `api` tem as `LIVEKIT_*` (#1217): o worker roda o workflow da call interna (portão, resposta do agent, notas ao fim). Sem ele, a call acontece, os agents entram e ouvem, mas não respondem. |
| `web` | `CALL_MEDIA_URL` | O mesmo valor de `LIVEKIT_URL` da `api`. A CSP da web só deixa o navegador abrir o áudio da call nesse host (#1215); sem ela, "Join call" não conecta. |
| `api` | `PORT`, `HOST` | Não definir: `3000` e `::`, que escuta em IPv6 e IPv4 |
| `api` | `RAILWAY_DOCKERFILE_PATH` | `apps/api/Dockerfile` |
| `api` | `OTEL_EXPORTER_OTLP_ENDPOINT` | Endpoint OTLP da stack do Grafana Cloud (`https://otlp-gateway-<região>.grafana.net/otlp`), do tile "OpenTelemetry" do portal (ADR-0033). Sem ela, nada é enviado |
| `api` | `OTEL_EXPORTER_OTLP_HEADERS` | `Authorization=Basic <instance id:token em base64>`, do mesmo tile; o token só com permissão de escrita |
| `api` | `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES` | `agora-api` e `deployment.environment.name=staging` |
| `web` | `API_ORIGIN` | `http://${{api.RAILWAY_PRIVATE_DOMAIN}}:3000` |
| `web` | `NGINX_RESOLVER` | `[fd12::10]`, o DNS da rede privada |
| `web` | `PORT` | Não definir: `8080`, a porta do domínio público |
| `web` | `ATTACHMENT_IMAGE_ORIGIN` | Origem das URLs assinadas do bucket `connectors`: esquema e host de uma delas, sem caminho. Conforme `CONNECTORS_S3_FORCE_PATH_STYLE`, é a de `CONNECTORS_S3_ENDPOINT` ou a mesma com o bucket no início do host. Sem ela, imagem de mensagem aparece como cartão de arquivo. |
| `web` | `RAILWAY_DOCKERFILE_PATH` | `apps/web/Dockerfile` |
| `valkey` | `VALKEY_PASSWORD` | Gerada só para o staging |
| `api`, `run-worker` | `LLM_GATEWAY_URL`, `LLM_GATEWAY_API_KEY` | O gateway de LLM ([ADR-0141](adr/0141-gateway-de-llm-auto-hospedado.md)): `http://${{llm-gateway.RAILWAY_PRIVATE_DOMAIN}}:8080` e a chave `agora` criada no gateway, o mesmo par nos dois serviços. As duas ou nenhuma; sem elas, OpenAI direta com `OPENAI_API_KEY` |
| `llm-gateway` | `ANTIRION_BOOTSTRAP_TOKEN`, `ANTIRION_ENCRYPTION_KEY` | Gerados só para o staging (`openssl rand -hex 32` e `openssl rand -base64 32`), sem imprimir. O token entra no console; a chave cifra as chaves dos provedores guardadas no volume e não pode mudar depois |
| `llm-gateway` | `ANTIRION_HOST`, `ANTIRION_PUBLIC_ORIGIN`, `ANTIRION_DATA_PLANE_URL` | `::` (a rede privada é IPv6), `https://<domínio do console>` e `http://${{llm-gateway.RAILWAY_PRIVATE_DOMAIN}}:8080` |

### Library e workers

Nomes conferidos em `apps/{api,run-worker,connectors}/src/config.ts` e `rust/crates/{core,credentials}/src/config.rs`. Para segredos, só os nomes são listados; os valores ficam no Railway e em `~/.config/agora/staging.env`, nunca no repositório.

| Serviço | Variáveis |
| --- | --- |
| `api` | `CORE_URL`, `CORE_API_TOKEN`, `CONNECTORS_URL`, `CONNECTORS_API_TOKEN`, `CREDENTIALS_URL`, `CREDENTIALS_API_TOKEN` |
| `run-worker` | `CORE_URL`, `CORE_RUN_WORKER_TOKEN`, `CREDENTIALS_URL`, `CREDENTIALS_RUN_WORKER_TOKEN`, `OPENAI_API_KEY`, `CONNECTORS_URL` e `CONNECTORS_API_TOKEN` (os mesmos valores da `api`; o run lê os anexos da mensagem, #709) |
| `core` | `CORE_PORT`, `CORE_DATABASE_URL`, `CORE_CALLER_TOKENS`, `CORE_EMBEDDER`, `CORE_OPENAI_API_KEY`, `RUST_LOG` |
| `credentials` | `CREDENTIALS_PORT`, `CREDENTIALS_DATABASE_URL`, `CREDENTIALS_ENCRYPTION_KEY`, `CREDENTIALS_CALLER_TOKENS`, `RUST_LOG` |
| `connectors` | `CONNECTORS_PORT`, `CONNECTORS_DATABASE_URL`, `CONNECTORS_API_TOKEN`, `CONNECTORS_CORE_URL`, `CONNECTORS_CORE_TOKEN`, `CONNECTORS_CREDENTIALS_URL`, `CONNECTORS_CREDENTIALS_TOKEN` |
| `connectors` (bucket) | `CONNECTORS_S3_ENDPOINT`, `CONNECTORS_S3_REGION`, `CONNECTORS_S3_BUCKET`, `CONNECTORS_S3_ACCESS_KEY_ID`, `CONNECTORS_S3_SECRET_ACCESS_KEY`, `CONNECTORS_S3_FORCE_PATH_STYLE` |
| `api`, `connectors`, `run-worker` (Temporal Cloud) | `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`, `TEMPORAL_API_KEY` |
| `core`, `credentials`, `connectors`, `run-worker`, `call-bridge` (Grafana Cloud) | `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES` |

As URLs internas usam referências do Railway, sem endereço fixo:

| Destino | Referência |
| --- | --- |
| Core (`CORE_URL`, `CONNECTORS_CORE_URL`) | `http://${{core.RAILWAY_PRIVATE_DOMAIN}}:3100` |
| Credentials (`CREDENTIALS_URL`, `CONNECTORS_CREDENTIALS_URL`) | `http://${{credentials.RAILWAY_PRIVATE_DOMAIN}}:3200` |
| Connectors (`CONNECTORS_URL`) | `http://${{connectors.RAILWAY_PRIVATE_DOMAIN}}:3300` |
| Postgres (`*_DATABASE_URL`) | `postgresql://${{Postgres.PGUSER}}:${{Postgres.PGPASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/<banco>` |

No fim da URL do Postgres, use `agora_api`, `agora_core`, `agora_credentials` ou `agora_connectors`, conforme o dono do banco. Tokens de chamadores são distintos por serviço; `CORE_CALLER_TOKENS` e `CREDENTIALS_CALLER_TOKENS` registram os chamadores `api`, `connectors` e `run-worker` com seus respectivos tokens.

No Core, `CORE_EMBEDDER=openai` e `CORE_OPENAI_API_KEY` são obrigatórios no staging: não use `fake`. Confira na partida o embedder `text-embedding-3-small` na linha `core listening`. O Core guarda os trechos e os vetores no próprio banco, `agora_core`, e a migration dele cria a extensão `vector`: o Postgres precisa trazê-la (ver [Busca vetorial no Postgres](#busca-vetorial-no-postgres)). Core e Credentials usam as portas 3100 e 3200, e Connectors, 3300.

Todos esses processos de aplicação exportam direto ao Grafana Cloud (ADR-0033), com `deployment.environment.name=staging` em `OTEL_RESOURCE_ATTRIBUTES`. Os nomes de serviço são `agora-core`, `agora-credentials`, `agora-connectors`, `agora-run-worker` e `agora-call-bridge`. No `call-bridge`, o histograma `agora.call.reply.hop.duration` (hop `total`: do fim da pergunta ao primeiro som do agent) dá o p50 e o p95 da call.

### Domínio de envio no Resend

O domínio `tryagora.ai` já está verificado. Para verificar outro (ou de novo, se o Resend acusar falha):

1. Em resend.com/domains, "Add domain" com o domínio e a região mais perto das pessoas.
2. No DNS do domínio, criar os registros que o Resend mostra: o TXT de DKIM (`resend._domainkey`), e o MX e o TXT de SPF do subdomínio de retorno (`send`). Um DMARC (`_dmarc`, `v=DMARC1; p=none;`) ajuda a entrega.
3. "Verify DNS records" e esperar o estado `Verified`. O remetente de `RESEND_FROM` precisa estar nesse domínio, senão o Resend recusa com 403 e o log mostra `email send failed` com `errorCode` `HTTP_403`.
4. Em resend.com/api-keys, criar a chave com "Sending access" restrita ao domínio, e pôr em `RESEND_API_KEY`.

Para conferir: convidar um endereço próprio em Members; o email chega, e o log da API mostra `email sent` com `kind` `invite`, sem o endereço.

### Rotas internas da `api`

As rotas `/internal/…` da `api` servem a serviços, não ao navegador, e cada uma é alcançada por um caminho só (#1272):

| Rota da `api` | Quem chama | Por onde |
| --- | --- | --- |
| `/internal/call-media/webhooks` | LiveKit Cloud, de fora do Railway | Pela `web`, em `https://staging.tryagora.ai/api/internal/call-media/webhooks`: é a única rota interna que o proxy encaminha |
| `/internal/call-bridge/…` | `call-bridge` | Rede privada, pelo endereço privado da `api` |
| `/internal/meeting-gateway/…` | `meeting-gateway` | Rede privada, pelo endereço privado da `api` |
| `/internal/calendar/…` | Email Worker dos convites (sem deploy) | Nenhum hoje: o `AGORA_API_URL` dele aponta para `api.staging.tryagora.ai`, domínio público que a `api` não tem |

Qualquer outro endereço sob `/api/internal/` na `web` recebe do próprio nginx o mesmo 404 da `api`, sem chegar a ela (`apps/web/nginx.conf.template`). Uma rota interna nova que precise ser chamada de fora entra nessa regra no mesmo pull request.

### Por que `NGINX_RESOLVER`

O nginx resolve o nome de um `proxy_pass` uma vez só, ao subir. Depois de um redeploy, a API pode ganhar outro endereço na rede privada, e a web continuaria chamando o antigo até ser reiniciada. Por isso o destino fica numa variável do nginx e ele pergunta de novo ao `resolver` a cada 10 s. O endereço do DNS vem de `NGINX_RESOLVER` para a imagem não depender do Railway: `127.0.0.11` numa rede do Docker (é o que o `scripts/smoke-images.sh` usa), `[fd12::10]` na rede privada do Railway. O Railway não promete que esse endereço nunca muda: se a web passar a responder 502 em `/api` depois de um deploy, confira o DNS interno na documentação de Private Networking. O 502 aparece no log da web como uma linha JSON com `"status":502` e o `upstream_status` e o `upstream_addr` da tentativa; a falha de conexão fica abaixo do nível `crit` do `error_log` (#321). Erros `crit`, como um diretório temporário sem permissão, chegam ao stderr só com a mensagem do nginx: eles vão por syslog a uma porta UDP local do container, e `apps/web/error-log-filter.sh` corta o IP do cliente, a requisição com a query, o Host e o Referer que o nginx acrescenta (ADR-0014). Nenhum arquivo os guarda; se o leitor ou o stderr ficarem lentos, erros se perdem, e o nginx não trava nem o número de processos cresce. Se o leitor (`socat`), o filtro ou o nginx morrer, o container sai com erro, e a política de reinício do serviço o sobe de novo (no Railway, por padrão, reiniciar em caso de falha).

O cache do resolver é de cada worker, e só é renovado no próximo pedido depois de vencer: não há uma consulta periódica compartilhada. Um primeiro 200 no IP novo pode vir de um worker sem cache enquanto outro ainda usa o IP antigo (#552). Por isso, depois de a API nova estar saudável e de terminarem os pedidos antigos, o smoke lê o `valid` de `nginx -T` e observa o `Date` das respostas estáticas até ultrapassar essa validade, inclusive o segundo do vencimento. Só então confere a API, sem retry de 502. A regressão mantém conexões presas a quatro workers, troca o IP e verifica pedidos posteriores também após uma segunda expiração. O `resolver` e o `proxy_pass` com variável continuam comuns a todos os caminhos da API, inclusive SSE; essa configuração já existia antes da compressão do PR #491.

## Gateway de LLM

O serviço `llm-gateway` ([ADR-0141](adr/0141-gateway-de-llm-auto-hospedado.md), #1225) leva os Runs por chave de API à OpenAI, à Anthropic e ao DeepSeek. As chaves dos provedores ficam só nele, cadastradas pelo fundador no console; nenhum serviço nosso as vê. Sobe sem arquivo de configuração: o que ele guarda (provedores, Models, chaves, a política) fica no volume.

**O que ele não guarda.** A política de observabilidade fica com a captura de conteúdo desligada e travada e com zero data retention:

```json
{"spec":{"observability":{"content":{"enabled":false},"zero_data_retention":true,"locked":["content.enabled","zero_data_retention"]}}}
```

Ela é aplicada por `PUT /admin/v1/settings/policies`, com o `If-Match` do `GET` anterior e o token de administração, e conferida por `GET` (testado em 2026-11-23 na mesma imagem). O runtime ainda manda `x-antirion-log-content: false` em cada chamada.

**Nome do Model.** Cada Model leva como nome o id do catálogo, senão não aparece no Ágora: `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `deepseek-v4-pro`, `deepseek-flash`. O deployment de cada um aponta para o mesmo id no provedor.

**Montagem** (todo comando com `--environment staging`):

1. **Fundador, no painel:** crie o serviço vazio `llm-gateway` no ambiente `staging`, com a imagem acima (por digest), um volume em `/var/lib/antirion` e um domínio público só para a porta 8081. Se o volume não for gravável pelo usuário da imagem (65532), defina `RAILWAY_RUN_UID=0`. O `railway add` não aceita `--environment`, e a guarda do repo o recusa.
2. **Worker:** as variáveis do serviço, geradas sem imprimir: `railway variables --service llm-gateway --environment staging --skip-deploys --set "ANTIRION_BOOTSTRAP_TOKEN=$(openssl rand -hex 32)" --set "ANTIRION_ENCRYPTION_KEY=$(openssl rand -base64 32)" --set "ANTIRION_HOST=::" --set "ANTIRION_PUBLIC_ORIGIN=https://<domínio>" --set 'ANTIRION_DATA_PLANE_URL=http://${{llm-gateway.RAILWAY_PRIVATE_DOMAIN}}:8080'`; depois `railway redeploy --service llm-gateway --environment staging`.
3. **Worker:** aplica a política acima e cria a chave `agora` (`POST /admin/v1/keys`, `{"name":"agora","spec":{}}`), lendo o token do Railway para uma variável do shell e a chave criada direto para `railway variables --set` na `api` e no `run-worker`, sem imprimir. `LLM_GATEWAY_URL` ainda não.
4. **Fundador, no console** (`https://<domínio>/ui/`, entrando com o token do passo 2, que está nas variáveis do serviço no painel): crie a sua conta, com segundo fator, e deixe de usar o token. Em **Providers**, cadastre OpenAI, Anthropic e DeepSeek com as chaves dele (o teste da conexão precisa passar). Em **Models**, crie os Models com os nomes acima.
5. **Worker:** com os Models criados, define `LLM_GATEWAY_URL` na `api` e no `run-worker` e faz o redeploy dos dois. Antes disso, nenhum Run muda de caminho.
6. **Prova:** um Run por provedor numa Room do staging; no console, o Request log mostra cada chamada com modelo, tokens e custo e sem corpo. Manage → Models mostra os três provedores como prontos.

**Voltar ao caminho direto:** remova `LLM_GATEWAY_URL` e `LLM_GATEWAY_API_KEY` da `api` e do `run-worker` e faça o redeploy. Os agents com modelo da Anthropic ou do DeepSeek ficam sem rodar (indisponível) até voltarem ao gateway ou serem editados.

## Valkey

Não há template oficial. O serviço `valkey` usa a imagem `valkey/valkey:9.1`, um volume montado em `/data` e este Start Command, que exige senha e grava em disco:

```sh
/bin/sh -c 'exec docker-entrypoint.sh valkey-server --requirepass "$VALKEY_PASSWORD" --appendonly yes --dir /data'
```

Não acrescente `--bind`. Sem arquivo de configuração, o Valkey já escuta em IPv4 e IPv6, que é o que a rede privada precisa. E um `--bind * -::*` sem aspas dentro do `sh -c` é expandido pelo shell: o `*` vira a lista de arquivos do diretório atual, que é `/data`. No primeiro início o diretório está vazio e tudo funciona; depois que o Valkey cria o `appendonlydir`, o reinício seguinte tenta escutar em `appendonlydir:6379` e o serviço encerra com código 1. As aspas simples em volta do comando deixam a senha para o `sh` de dentro do contêiner expandir, entre aspas duplas.

## Dormir

O "Serverless" do Railway fica ligado em `web`, `api`, `core` e `credentials`, e desligado em `Postgres`, `valkey`, `connectors` e `run-worker`. Connectors e Run Worker fazem long-poll no Temporal e não dormem. Core e Credentials podem dormir quando ociosos. O ambiente inteiro fica desligado por padrão, por decisão do fundador em 2026-10-29; o sono automático só se aplica enquanto ele estiver ligado. Um serviço dorme depois de alguns minutos sem enviar pacotes para fora, e acorda com o primeiro pedido que chega pela rede privada ou pelo domínio; esse primeiro pedido pode receber 502 enquanto o contêiner sobe.

A `web` não abre conexão sozinha e dorme. A `api` mantém conexões abertas com o Postgres e com o Valkey, e o cliente do Valkey liga o keepalive de TCP; um stream SSE aberto também a mantém acordada. Se a `api` não aparecer dormindo depois do período sem uso, é isso: o ajuste (fechar conexões ociosas) é uma mudança de código, que vira issue própria.

## Domínio e TLS

1. No serviço `web`, crie o domínio `staging.tryagora.ai` na porta 8080. O Railway mostra um `CNAME` e um `TXT` de verificação; os dois são necessários.
2. No Cloudflare, na zona `tryagora.ai`, crie o `CNAME staging` com o proxy ligado e o `TXT` como o Railway pediu.
3. Modo SSL/TLS da zona: **Full**, não "Full (strict)".

O stream da Room atravessa dois proxies. O Railway encerra uma requisição depois de 15 minutos, ou de 5 minutos sem dados; o Cloudflare, depois de 100 a 125 s sem dados. O batimento de 15 s da #13 mantém os dois abertos, o servidor encerra o stream aos 10 minutos e o navegador reconecta pelo último `seq`. As respostas do stream saem com `Cache-Control: no-cache, no-transform`, para o Cloudflare não comprimir nem segurar eventos.

**Acesso só dos fundadores (decisão do fundador, pendente).** A recomendação da issue é o Cloudflare Access na frente de `staging.tryagora.ai`, com uma política pelo email dos fundadores e sessão longa; não exige código no Ágora. Um retorno que um servidor externo chama direto (não o navegador) precisaria de um aplicativo de Bypass no Access.

## Operação

Por decisão do fundador em **2026-10-29**, o staging fica **desligado por padrão** e só é ligado durante o uso. Há comandos do orquestrador para ligar e desligar o ambiente; eles ficam fora do repositório. A operação é limitada ao ambiente `staging` do projeto `agora`. Os comandos de consulta abaixo usam a CLI do Railway logada nesse projeto.

| Tarefa | Como |
| --- | --- |
| Ver logs | Painel do serviço, aba Logs, ou `railway logs --service api --environment staging`. A API escreve uma linha JSON por evento, com `x-request-id`; o conteúdo das Rooms não vai para os logs. |
| Rodar uma migration à mão | Normalmente não precisa: o Pre-deploy Command roda em todo deploy da `api`, e "Redeploy" no painel roda de novo. À mão: `railway ssh --service api --environment staging` e, no contêiner, `node dist/migrate.mjs`. |
| Desligar | Usar o comando do orquestrador: para todos os serviços, inclusive `Postgres` e `valkey`. Os volumes preservam os dados; não apagar volumes nem o bucket. |
| Ligar | Usar o comando do orquestrador: sobe a última versão de cada serviço, sem build, na ordem bancos (`Postgres`, `valkey`), Rust (`core`, `credentials`), apps (`api`, `run-worker`, `connectors`, `web`). Leva cerca de 1 minuto. |
| Restaurar o banco | O staging não tem PITR (fica para a produção). Restaure um backup do volume do `Postgres` pela aba Backups do serviço (o Railway troca o volume e reinicia o banco) e faça "Redeploy" da `api` para ela reabrir as conexões. Para levar um dump: `pg_dump` contra a URL pública temporária do Postgres e `pg_restore --clean` no banco `agora_api`. |

### Nota de segurança — 2026-10-29

No incidente de segurança do Railway de **20 a 22/10/2026**, variáveis de clientes foram decifradas. Em 2026-10-29, todos os segredos gerados por nós foram trocados: auth, senha do Valkey, API key do Qdrant (serviço retirado na #1073), chave do cofre e tokens entre serviços, conforme a verificação da #256. A chave revogada da OpenAI foi substituída. Os segredos de fornecedores **Google, Resend, Temporal e Grafana ainda estão para trocar**. Esta nota registra o estado nessa data; não contém valores de segredos nem comprova uma rotação posterior.

## Busca vetorial no Postgres

Desde a [#1073](https://github.com/try-agora-ai/agora/issues/1073) ([ADR-0128](adr/0128-busca-vetorial-do-core-em-pgvector.md)), os trechos e os vetores ficam na tabela `chunk` do banco `agora_core`, com a extensão `vector` (pgvector 0.8). O serviço `Postgres` continua na imagem do template oficial do Railway, `ghcr.io/railwayapp-templates/postgres-ssl:18`, que já oferece a extensão: em 2026-11-17, `vector` 0.8.7 com PostgreSQL 18.6 (Debian `pgdg13+2`). A imagem não é trocada pela do pgvector; vale o mesmo para a produção (decisão de 2026-11-18 na [#1128](https://github.com/try-agora-ai/agora/issues/1128), [ADR-0128](adr/0128-busca-vetorial-do-core-em-pgvector.md)). Em vez de fixar a imagem, o Core confere na partida, antes das migrations, a versão do `vector` e recusa subir, com o motivo no log, quando o Postgres não oferece a extensão em 0.8.6 ou mais, ou quando a instalada no `agora_core` está abaixo disso (`the vector extension of the database is …, below the minimum 0.8.6`).

Quando o Railway atualizar a imagem do template, a extensão já criada no `agora_core` fica na versão antiga até alguém rodar `ALTER EXTENSION vector UPDATE` nesse banco. Para conferir as duas versões:

```sql
SELECT (SELECT extversion FROM pg_extension WHERE extname = 'vector') AS instalada,
       (SELECT default_version FROM pg_available_extensions WHERE name = 'vector') AS oferecida;
```

Conferência de completude, a qualquer momento, no banco `agora_core`: quantos documentos ativos têm menos trechos do modelo atual do que a linha publicou. O esperado é 0.

```sql
SELECT count(*) AS incompletos
FROM document d JOIN data_source s ON s.id = d.data_source_id AND s.workspace_id = d.workspace_id
WHERE d.status = 'active' AND s.status = 'active'
  AND d.chunk_count <> (SELECT count(*) FROM chunk c
                        WHERE c.document_id = d.id AND c.model = 'text-embedding-3-small');
```

Um documento incompleto se repara na próxima escrita dele (o mesmo texto refaz os trechos e chama o embedder); a métrica `core.revision.repairs` (`kind=missing_chunks`) conta esses reparos. O roteiro da passagem do staging para esta forma, com a cópia dos vetores que já existiam, está na [#1073](https://github.com/try-agora-ai/agora/issues/1073); o passo 1 dele (trocar a imagem) não foi feito e não se aplica.

### Migração da produção

Ainda não executada (fora da #1128). Só no ambiente de produção, com o aval do fundador para cada passo que muda o ambiente:

1. **Imagem.** O serviço `Postgres` fica na imagem do template, `ghcr.io/railwayapp-templates/postgres-ssl:18`, sem trocar a imagem. Rode o SQL das duas versões acima no `agora_core`. `oferecida` precisa ser 0.8.6 ou mais; se for menos, ou nada, pare: o Core não sobe sobre esse Postgres. `instalada` vazia é o normal antes da `0007`. Se `instalada` vier abaixo de 0.8.6, rode `ALTER EXTENSION vector UPDATE` no `agora_core` e repita o SQL até as duas passarem.
2. **Janela de manutenção e backup.** Pare os serviços que escrevem no Core, `connectors` (documentos e remoções; a fila de upsert espera no Temporal) e `api` e `run-worker` (criação de fontes): a produção fica fora do ar até o passo 5. Só então faça o `pg_dump -Fc` de cada banco e os globals, guardados fora do repositório, e restaure num Postgres descartável com a contagem de linhas conferida, como no staging (#1073). Sem escritas depois do dump, o rollback por restauração não perde nada.
3. **Core.** Publique o Core com a migration `0007_chunk`. Na partida ele confere a versão, cria a extensão e a tabela `chunk` e apaga `index_write`, `pending_index_cleanup` e `document.collection`. O log tem `core listening`; uma recusa da versão aparece antes, e nada é aplicado.
4. **Vetores.** Se a produção tinha o Qdrant com documentos, copie os vetores com o `copy-vectors.ts` da [#1073](https://github.com/try-agora-ai/agora/issues/1073#issuecomment-6940089738), com o Qdrant ainda de pé, e rode de novo até `copied 0`. Sem Qdrant, ou sem documentos, pule.
5. **Conferência e reabertura.** A consulta de completude acima devolve 0. Religue `api`, `run-worker` e `connectors`, e uma busca pela tela devolve um documento conhecido.
6. **Qdrant.** Apague `QDRANT_URL` e `QDRANT_API_KEY` do `core` e pare o serviço `qdrant`; remover o serviço e o volume pede a confirmação do fundador.

Rollback: a `0007` apaga `document.collection`; voltar ao Core anterior pede restaurar o dump do `agora_core`, publicar a versão anterior, recolocar `QDRANT_*` e religar o `qdrant`, tudo antes de reabrir no passo 5. Depois da reabertura, o Core novo já recebeu escritas que o dump não tem e que o Qdrant não recebeu: a saída deixa de ser a restauração e passa a ser a correção publicada adiante.

## Custo estimado das peças novas

O plano **Hobby custa US$ 5/mês e inclui US$ 5 de uso**. O uso que exceder esse crédito é cobrado à parte; não se soma US$ 5 novamente ao uso total acima de US$ 5. Os [preços do Railway](https://docs.railway.com/pricing/plans), conferidos em 2026-10-29, são RAM a US$ 10/GB/mês, CPU a US$ 20/vCPU/mês e volume a US$ 0,15/GB/mês. O [bucket custa US$ 0,015/GB/mês](https://railway.com/pricing).

Premissas de orçamento, **não medições nem limites configurados**: uma réplica por serviço, carga leve, mês de 30 dias (720 h), RAM e CPU médias constantes durante o tempo ligado. Não descontamos o sono automático de Core/Credentials, para comparar um mês inteiro ligado com 22 dias úteis de 4 h (88 h, ou 12,22% do mês). Supomos 1 GB no bucket, retido o mês todo mesmo com os serviços parados. Os vetores do Core ficam no Postgres existente ([ADR-0128](adr/0128-busca-vetorial-do-core-em-pgvector.md)), cujo crescimento a tabela não estima.

| Peça nova | RAM média (GB) | CPU média (vCPU) | Ligada 720 h | Ligada 88 h |
| --- | --- | --- | --- | --- |
| Core | 0,25 | 0,010 | US$ 2,70 | US$ 0,33 |
| Credentials | 0,125 | 0,005 | US$ 1,35 | US$ 0,17 |
| Connectors | 0,50 | 0,020 | US$ 5,40 | US$ 0,66 |
| Bucket (1 GB) | — | — | US$ 0,015 | US$ 0,015 |
| **Total das peças novas** | **0,875** | **0,035** | **US$ 9,47** | **US$ 1,17** |

Compute = `(RAM × 10 + vCPU × 20) × horas/720`; volume e bucket não são reduzidos pelas horas. Totais arredondados só ao fim. A fatura do projeto é `máximo(US$ 5, uso total do projeto)`: inclui também as peças já existentes, que não foram estimadas aqui. A tabela exclui o crescimento incremental dos bancos no Postgres existente, backups, tráfego de saída, impostos, OpenAI, Temporal Cloud e Grafana Cloud. O consumo real deve ser conferido no painel de uso após as sessões; mais documentos ou sincronizações podem aumentar RAM, CPU e armazenamento.

## Montar do zero

A ordem que o ambiente foi montado, para refazer ou criar outro igual:

1. Projeto `agora`, ambiente `staging`, região US East.
2. `Postgres` pelo template oficial, com a imagem dele (`ghcr.io/railwayapp-templates/postgres-ssl:18`), que traz a extensão do Core; o Core recusa subir se a versão do `vector` ficar abaixo do mínimo (veja "Busca vetorial no Postgres"). Uma vez, crie os bancos `agora_api`, `agora_core`, `agora_credentials` e `agora_connectors` (ADR-0004: um banco por serviço), pelo Data do serviço no painel ou com `psql` na URL do Postgres. O Pre-deploy Command da `api` não cria o banco e falha até ele existir.
3. `valkey` com a imagem, o volume e o Start Command acima.
4. Bucket `connectors` com as credenciais S3 só nas variáveis.
5. `core` e `credentials` a partir da `development`, com Root Directory `rust`, Dockerfile `crates/<serviço>/Dockerfile`, watch path `rust/**` e as variáveis acima.
6. `api`, `run-worker`, `connectors` e `web` a partir da `development`, com as variáveis da tabela e o Pre-deploy Command da `api`. Workers conectados ao Temporal Cloud. Instalar o app do Railway no GitHub é um passo único pelo navegador.
7. Domínio só da `web` e registros no Cloudflare. Serverless em `web`, `api`, `core` e `credentials`.
8. Desligar todo o ambiente pelo comando do orquestrador após conferir o funcionamento.

Conferência: `curl -I https://staging.tryagora.ai/` responde 200 com os cabeçalhos de segurança da #32, e `curl https://staging.tryagora.ai/api/health` responde `{"status":"ok",…}`.

A [verificação do orquestrador de 2026-10-29](https://github.com/try-agora-ai/agora/issues/256#issuecomment-6510354509) registrou migrations dos Connectors aplicadas, workers `upsert-queue` e `connectors` em `RUNNING` e o caminho API → Core → OpenAI → Qdrant (o índice da época, retirado na #1073): criação da fonte 201, indexação 200 (`chunk_count:1, embedded_chunks:1`), busca 200 com o trecho (score 0,33) e remoção da fonte de teste 200. **Parcial: falta o fundador enviar um MD pela Library com login do Google** e buscá-lo numa Room. O teste direto ao Core a partir do container da API não substitui essa prova pela tela.
