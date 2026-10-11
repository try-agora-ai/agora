# Experimento: telemetria de ponta a ponta com OpenTelemetry, Hono e Temporal

Investigação da issue #8. Não é código de produto: é um exemplo que roda, serve de prova e de
referência para a issue #22 ("Registro de runs e custo"). O resultado, com a configuração
recomendada, está no comentário da issue #8.

## Como rodar

Precisa de Node.js 24, pnpm e Docker. Na raiz do repositório:

```bash
pnpm install                                  # o experimento usa o Hono, o pg e o Redis da API
cd experiments/otel && pnpm install
pnpm demo                                     # um comando: sobe tudo, confere e derruba
```

`pnpm demo` sobe Postgres, Redis e Jaeger (docker compose, projeto `agora-otel-spike`), o servidor
de desenvolvimento do Temporal (baixado pelo SDK na primeira vez), um serviço externo de mentira, o
worker e a API instrumentados; faz as requisições; lê os rastros de volta do Jaeger; e imprime
`PASSOU` ou `FALHOU` para cada critério de aceite da issue. Sai com código 1 se algum falhar.

Cada execução grava os rastros e os logs em `output/`, que o git ignora. Os arquivos de
`evidence/` são a saída citada no comentário da issue #8 e não são alterados por uma execução nova.

| Comando | O que faz |
| --- | --- |
| `pnpm demo` | A demonstração inteira, em cinco fases (abaixo). Leva cerca de um minuto e meio. |
| `pnpm demo --keep` | O mesmo, mas deixa o Jaeger no ar: abra o endereço do "Rastro principal" impresso ao final. Derrube depois com `docker compose down --volumes`. |
| `pnpm bench` | Mede o tempo de partida e a latência por requisição com e sem instrumentação. |
| `pnpm replay` | Roda o workflow com e sem os interceptadores e reexecuta (replay) cada histórico nas duas configurações. |
| `node --import ./src/telemetry/register.ts src/probe/http-client.ts` | Sonda: quais formas de importar `node:http` saem instrumentadas. Rode também `http-client-cjs-first.ts`. |

Portas (todas em 127.0.0.1, mudáveis por variável de ambiente): Postgres `SPIKE_POSTGRES_PORT`
5547, Redis `SPIKE_REDIS_PORT` 6393, interface do Jaeger `SPIKE_JAEGER_UI_PORT` 16697, OTLP
`SPIKE_OTLP_HTTP_PORT` 4338, Temporal `SPIKE_TEMPORAL_PORT` 7244, API `SPIKE_API_PORT` 3113,
serviço externo `SPIKE_DOWNSTREAM_PORT` 3114. Para rodar duas cópias na mesma máquina, troque
também o nome do projeto do Docker Compose com `COMPOSE_PROJECT_NAME`.

## As fases da demonstração

1. **Configuração recomendada.** Confere os quatro critérios verificáveis: um rastro só da
   requisição até a chamada de saída da activity; spans com o nome do padrão da rota; linha de log
   com o id do rastro; nenhuma palavra-canário e nenhum atributo fora da lista de permitidos.
2. **Sem a lista de permitidos.** Mostra o que as instrumentações gravam por padrão.
3. **Sem o gancho de ESM.** Mostra quais instrumentações dependem dele. Nesta fase, e no caminho
   completo com o cliente do Temporal carregado, o resultado é o mesmo com e sem o gancho.
4. **Com o middleware `@hono/otel`** no lugar do nosso.
5. **API empacotada com esbuild**, com e sem `pg` e `@redis/client` dentro do pacote. Não é o
   formato da imagem de contêiner: aqui o `register.ts` sai do código-fonte, com o `node_modules`
   completo ao lado (veja "Limites").

As palavras-canário (`src/canaries.ts`) entram por todos os canais em que o produto carregaria
conteúdo de usuário: query string, corpo da requisição, cabeçalho `authorization`, parâmetro de
SQL, SQL com o valor dentro do texto, mensagem de erro, e a query string e o corpo da chamada de
saída (o "prompt").

## O que tem aqui

```
src/
  telemetry/
    register.ts            # entrada do `node --import`: gancho de ESM e partida do SDK
    sdk.ts                 # provedor, exportador OTLP, instrumentações (http, undici, pg, redis)
    attributes.ts          # ÚNICO lugar com nomes de atributos e a lista de permitidos
    allowlist-exporter.ts  # remove atributos fora da lista, no exportador OTLP (não filtra nomes)
    hono-route.ts          # middleware: nome do span = MÉTODO + padrão da rota
    log-correlation.ts     # acrescenta trace_id e span_id às linhas do logger
  api.ts                   # a API de verdade (`createApp` de apps/api) com a casca instrumentada
  spike-routes.ts          # rotas só do experimento: Postgres, Redis, Temporal, casos de vazamento
  temporal/                # worker, um workflow, uma activity com duas chamadas HTTP de saída
  probe/                   # sondas de `node:http` em ESM
scripts/                   # demo.mjs, bench.mjs, replay.mjs, lib.mjs
evidence/                  # saída das execuções usadas no comentário da issue (versionada)
output/                    # saída de cada execução nova (ignorada pelo git)
```

A API de exemplo não foi copiada nem alterada: `src/api.ts` importa `createApp` de `apps/api` e
troca só o que fica em volta (o `--import`, o middleware de rota, o logger com o id do rastro e o
cliente do Temporal com o interceptador). Sem o `--import`, ou com `OTEL_SDK_DISABLED=true`, ela
roda como a API de hoje.

## Por que um `package.json` próprio, fora do workspace

O experimento traz cerca de vinte dependências diretas (SDK do OpenTelemetry, SDK do Temporal com um binário
nativo e o webpack) que o produto ainda não decidiu adotar. Dentro do workspace elas entrariam no
`pnpm-lock.yaml` da raiz, seriam instaladas no CI e nas imagens, e passariam por `pnpm check:deps`
e `pnpm -r typecheck`. Por isso este diretório é uma raiz pnpm separada (`pnpm-workspace.yaml`
próprio, lockfile próprio). O que ele compartilha com o repositório:

- o código-fonte da API e do domínio, por import relativo;
- as cópias de `hono`, `pg` e `@redis/client` da API e do domínio, por `link:` — com duas cópias
  do Hono, `routePath` de uma não lê o contexto criado pela outra;
- o Biome da raiz, que cobre este diretório (`pnpm lint` na raiz).

`pnpm verify` na raiz não instala nem executa nada daqui. A checagem de tipos do experimento é
`pnpm typecheck` neste diretório.

## Limites

É um experimento de um dia. Não cobre métricas, amostragem, SSE, o destino da telemetria em
produção nem os spans de modelos (`gen_ai.*`). A lista do que não foi verificado está no
comentário da issue #8.

Três pontos em que o código daqui **não** serve de modelo para o produto, medidos pela revisão
independente:

- **A lista de permitidos não é uma garantia completa.** Ela segura atributos, eventos de exceção
  (fica só `exception.type`), o texto do status, atributos de links e o recurso. Não filtra nomes
  de span nem nomes de evento: o span do `pg` leva o nome de uma consulta preparada ou a primeira
  palavra do SQL, e um span criado à mão leva o nome que o código der. Não confere o valor de um
  atributo permitido. E vale só para o exportador que ela embrulha: um segundo exportador ou
  processador no mesmo provedor recebe o span cru. Não há teste automatizado dessa barreira, a
  varredura do `pnpm demo` compara as palavras-canário com maiúsculas exatas, e
  `SPIKE_ATTRIBUTES=raw` desliga a lista inteira (existe só aqui).
- **A fase 5 não é a imagem.** Com o `register.ts` também empacotado e o gancho de ESM ligado, a
  API não sobe sem `@opentelemetry/instrumentation` em `node_modules`. Sem o gancho, e com `pg` e
  `@redis/client` fora do pacote, ela sobe e gera os spans de HTTP, `pg` e Redis.
- **O encerramento.** `await telemetry.shutdown()` em `src/api.ts` não tem prazo nem captura de
  erro: com o coletor fora do ar ou mudo, o processo leva de 7,5 a 10 segundos para sair e sai com
  código 1.
