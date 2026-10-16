# ADR-0032: Os serviços enviam traces e logs direto ao Grafana Cloud por OTLP/HTTP, sem coletor, por um pacote único de telemetria

Status: proposta
Data: 2026-10-16
Origem: #173. Complementa o ADR-0014 (o que a telemetria leva) e o ADR-0021 (que previa um coletor no Railway). A investigação técnica é da #8.

## Contexto

O ADR-0014 decidiu emitir telemetria em OpenTelemetry para uma só ferramenta, sem o texto das Rooms. O fundador escolheu o Grafana Cloud (2026-10-16) e pediu o mínimo útil: o trace de cada requisição e os logs ligados a ele, sem dashboards nem coletor. A #8 mostrou que a instrumentação do `pg` não funciona com o `pg` dentro do bundle, que as instrumentações gravam por padrão query string, IP e texto de SQL, e que o encerramento precisa de prazo. O fundador decidiu na #8 que um pacote `packages/telemetry` seria o único lugar que cria provedor e exportadores.

## Decisão

- **Destino:** cada serviço exporta traces e logs por OTLP/HTTP com protobuf direto ao endpoint do Grafana Cloud. Não há coletor nosso. A linha "Coletor OpenTelemetry" da tabela do ADR-0021 deixa de valer.
- **Configuração:** só as variáveis padrão do OpenTelemetry: `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME` e `OTEL_RESOURCE_ATTRIBUTES`. Sem `OTEL_EXPORTER_OTLP_ENDPOINT` (ou com `OTEL_SDK_DISABLED=true`), nada é iniciado nem exportado: é o caso do desenvolvimento e dos testes.
- **Um pacote só:** `packages/telemetry` é o único que importa `@opentelemetry/*`, e não importa nada do repositório. Ele inicia o SDK, define os nomes (`names.ts`, o "módulo único" do ADR-0014) e aplica a lista de permitidos. Os apps usam só o que ele exporta.
- **Barreira na saída:** o único exportador de spans passa por `safeSpanExporter`, que deixa sair só os atributos de uma lista, o código do status (sem o texto), eventos `exception` só com o tipo, e nomes de span em formatos conhecidos (`MÉTODO /rota`, `OPERAÇÃO tabela`, conexões do `pg`); qualquer outro nome vira `span`. O texto do SQL é lido para achar a operação e a tabela e nunca sai.
- **Span de requisição nosso, não da instrumentação HTTP:** um middleware da API abre o span de servidor por `traceRequest`, com o padrão da rota, o método, o status e a duração. A instrumentação de `node:http` fica desligada: ela grava caminho, query string, IP e user agent, e depende do gancho de carregamento de ESM.
- **Postgres pela instrumentação oficial** (`@opentelemetry/instrumentation-pg`), só dentro de uma requisição (`requireParentSpan`) e nunca com `enhancedDatabaseReporting`. Para ela funcionar, o `pg` fica fora do bundle da API e a imagem leva o `pg` e as dependências dele em `node_modules`; a telemetria é carregada antes do programa por `node --import ./dist/instrument.mjs`.
- **Logs:** o logger JSON continua na saída padrão, passa a levar `trace_id` e `span_id` e encaminha os mesmos registros por OTLP logs. O domínio não importa o OpenTelemetry: o logger recebe duas funções (`context` e `forward`).
- **Encerramento:** a saída do processo espera a telemetria enviar a fila por no máximo 3 segundos e ignora a falha do exportador.

## Alternativas rejeitadas

- **Coletor no Railway (como previa o ADR-0021):** mais um serviço para operar e pagar, e uma segunda barreira de redação que hoje não precisamos, porque a barreira está no processo. Volta se quisermos amostragem por cauda, redação centralizada ou trocar de destino sem reimplantar.
- **OTLP/HTTP com JSON:** facilitaria o receptor falso dos testes, mas o Grafana Cloud aceita JSON "só para testes de baixo volume".
- **`@opentelemetry/sdk-node` ou `auto-instrumentations-node`:** ligariam instrumentações que ninguém revisou, e várias gravam conteúdo por padrão.
- **`@opentelemetry/instrumentation-http` com o nome da rota informado pelo Hono (a recomendação da #8):** grava atributos que a barreira teria de remover, e na imagem empacotada depende de `node:http` ser carregado por CommonJS, o que a API não garante.
- **Instrumentação do Valkey (`@redis/client`) e do `fetch`:** fora do mínimo. A do Valkey também exigiria tirar o cliente do bundle.
- **Gancho de ESM (`module.register`) da #8:** custa partida e pacotes na imagem; o `pg` é CommonJS e é instrumentado sem ele.

## Consequências

- A imagem da API fica um pouco maior (o `pg` e 13 pacotes dele, menos de 1 MB) e a partida carrega o SDK. Tirar o `pg` do `external` do build apaga os spans do banco sem erro nenhum; o teste de fumaça da imagem exige um span do Postgres por isso.
- Um span criado à mão com outro nome sai como `span` até alguém acrescentar o formato a `names.ts`; um atributo novo só sai depois de entrar na lista. Os dois são decisões de privacidade, revistas no pull request.
- O valor de um atributo permitido não é conferido, só a chave: `server.address` e `db.namespace` confiam que são nomes de máquina e de banco.
- Requisições SSE: o span termina quando a resposta começa, não quando o stream fecha.
- Não propagamos `traceparent` vindo de fora: a API é a borda pública, e cada requisição abre um trace novo.
- O Run Worker (#18, pull request #167) usa o mesmo pacote quando entrar: falta ligar o interceptador `@temporalio/interceptors-opentelemetry-v2` e o span da chamada ao modelo, com os nomes `gen_ai.*` em `names.ts`.

## Como é conferido

- `apps/api/src/telemetry.int.test.ts` sobe a API como a imagem a roda (`node --import`) contra um receptor OTLP falso: confere o span com a rota em padrão, o status e a duração, o span do Postgres no mesmo trace e a linha de log com o mesmo `trace_id`, na saída padrão e por OTLP. O mesmo arquivo varre, sem diferenciar maiúsculas, tudo o que o receptor recebeu e a saída padrão em busca do texto de uma mensagem de Room, do nome, do email e do IP de uma pessoa.
- `packages/telemetry/src/safe-span-exporter.unit.test.ts` confere a barreira: atributos, texto do status, eventos, nomes e SQL.
- `apps/api/src/config.unit.test.ts` confere que sem endpoint a telemetria fica desligada; `packages/domain/src/platform/logger.unit.test.ts`, os campos do trace e o encaminhamento.
- `scripts/smoke-images.sh` exige um span do Postgres vindo da imagem da API.
- `biome.json` (`noRestrictedImports`) e `bun run check:deps` barram `@opentelemetry/*` fora de `packages/telemetry`.
- Falta: a prova no Grafana Cloud do staging (feita pelo orquestrador na #173), o worker (#18) e a amostragem, que hoje é 100%.

## Quando rever

- O volume de spans ou logs ultrapassar o plano gratuito do Grafana Cloud: entra amostragem, e talvez o coletor.
- Um segundo destino de telemetria, ou a necessidade de redação central para vários serviços.
- A instrumentação do `pg` passar a exigir o gancho de ESM, ou o Bun passar a manter o `pg` instrumentável dentro do bundle.

## Em linguagem simples

A API passa a mandar para o Grafana Cloud, a ferramenta de monitoramento escolhida, um registro de cada pedido que recebe (qual rota, quanto demorou, se deu erro, que consultas fez ao banco) e as linhas de log ligadas a esse pedido. Assim, diante de um erro, dá para ir da linha do log ao caminho inteiro do pedido. Os dados vão direto, sem um servidor intermediário nosso, o que economiza custo e operação. Nada do que as pessoas escrevem, nem nome, email ou IP, sai nessa telemetria: um filtro dentro do próprio processo só deixa passar o que está numa lista, e um teste confere isso com palavras de teste. Sem as variáveis de conexão, nada é enviado.
