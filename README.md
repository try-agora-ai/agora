# Ágora

Workspace colaborativo em que pessoas e agents de IA trabalham juntos em Rooms.

O repositório está no início: por enquanto ele é o esqueleto em que o produto será construído. A web e a API sobem com um comando, a API fala com o Postgres e com o Valkey, e todo pull request passa por lint, tipos, testes e build. O trabalho é organizado em Milestones (entregas apresentáveis), épicos (etapas demonstráveis) e issues, todos no GitHub.

## Como rodar

Você precisa de [Node.js 24](https://nodejs.org) (a versão está em `.nvmrc`), [pnpm](https://pnpm.io) e Docker com `docker compose`. Com o Node instalado, `corepack enable` deixa o pnpm na versão certa. Em outra versão do Node, `pnpm verify` e `pnpm dev` param logo no início com um aviso.

```bash
pnpm install
pnpm dev
```

O `pnpm dev` faz tudo, nesta ordem:

1. cria o `.env` a partir do `.env.example`, se ele não existir (e acrescenta as variáveis que faltarem num `.env` que já existe, sem mexer nas outras);
2. sobe Postgres e Valkey com `docker compose` e espera os dois ficarem prontos;
3. aplica as migrations no banco da API;
4. sobe a API em `http://localhost:3000` e a web em `http://localhost:5173`, as duas recarregando a cada mudança.

Abra `http://localhost:5173`: a página inicial chama a API e mostra a resposta da rota de exemplo e o estado do Postgres e do Redis. Para conferir a API direto: `curl -i http://localhost:3000/health`.

`Ctrl+C` encerra a API e a web, e `kill` no `pnpm dev` também: nenhuma das duas fica para trás segurando a porta. Se uma delas cai, a outra é encerrada e o comando sai com erro. Postgres e Valkey continuam no ar; `pnpm infra:down` derruba os dois.

O servidor de chave-valor é o [Valkey](https://valkey.io), que fala o mesmo protocolo do Redis ([ADR-0017](docs/adr/0017-valkey-no-lugar-do-redis.md)). A biblioteca de conexão continua sendo `@redis/client`, e por enquanto o serviço do `compose.yaml`, as variáveis (`REDIS_URL`, `REDIS_PORT`, `TEST_REDIS_URL`), os arquivos e a tela de saúde ainda dizem "Redis": a renomeação vem num pull request próprio. Onde este documento diz Redis, o servidor é o Valkey.

Se alguma porta já estiver ocupada na sua máquina, troque-a no `.env` (`POSTGRES_PORT`, `REDIS_PORT`, `PORT`, `WEB_PORT`) e ajuste os endereços que a usam no mesmo arquivo.

## Como testar

Os testes de integração usam Postgres e Valkey de verdade, os mesmos do `docker compose`. Um teste (`packages/domain/src/platform/redis.int.test.ts`) falha se o `TEST_REDIS_URL` apontar para um Redis. O setup cria um banco de teste por worker do Vitest a partir das migrations reais; o banco de desenvolvimento não é tocado.

```bash
pnpm infra:up                                  # uma vez
pnpm --filter @agora/api test src/routes/health.routes.int.test.ts   # um arquivo
pnpm --filter @agora/api test                  # um pacote
pnpm verify                                    # o que o CI roda: lint, fronteiras, código morto, padrões, glossário, skills, tipos, testes e build
./scripts/smoke-images.sh                      # constrói as imagens e confere que sobem
```

| Comando | O que faz |
| --- | --- |
| `pnpm lint` | Biome: lint e formatação, sem alterar arquivos; aviso também falha. `pnpm format` corrige. |
| `pnpm check:deps` | Confere as dependências de cada pacote contra as fronteiras da arquitetura e se toda versão está no catálogo de `pnpm-workspace.yaml`. |
| `pnpm check:boundaries` | Confere a fronteira entre módulos de `packages/domain`. |
| `pnpm check:unused` | knip: arquivos, exports e dependências sem uso. |
| `pnpm check:patterns` | Acusa teste desligado (`it.todo`, `skipIf`, `runIf`, `fails`) e `catch` cujo corpo é só um comentário. |
| `pnpm check:node` | Confere se o Node em uso é o do `.nvmrc`. Roda no começo do `pnpm verify` e do `pnpm dev`. |
| `pnpm check:glossary` | Procura sinônimos que o glossário manda não usar e falha se achar algum. |
| `pnpm check:skills` | Confere as skills de `.agents/skills/` contra `vendor.lock.json`: hash das pastas de fornecedores, pasta fora da trava, caractere Unicode invisível, byte NUL fora de imagem, versão móvel em `allowed-tools` e comando executado ao carregar fora da lista. Sem rede. |
| `pnpm skills:outdated` | Compara o commit travado de cada skill de fornecedor com o repositório de origem e abre ou atualiza uma issue; `--dry-run` só mostra. Não atualiza nada. |
| `pnpm skills:vendor <nome> --commit <sha>` | Copia de novo uma skill de fornecedor no commit dado, reaplica os ajustes locais e regrava a trava. À mão, em pull request próprio. |
| `pnpm check:agents` | Confere se o `AGENTS.md` da raiz cabe no limite de 100 linhas e 1.500 palavras. |
| `pnpm check:pr <arquivo>` | Confere, antes de abrir um pull request, a origem e o destino das branches, a descrição (modelo, `Testes alterados:`, `Dependência nova:`) e os commits, contra a `origin/development` (`--base origin/main` para uma promoção). |
| `pnpm branches:prune` | Apaga as branches locais já mescladas em `development` e os worktrees cuja branch não existe mais no remoto. Nunca toca em `development` nem na `main`. `--dry-run` só mostra. |
| `pnpm arch:validate` | Valida o modelo de arquitetura em LikeC4 (baixa o LikeC4 com `npx`). |
| `pnpm test:scripts` | Testes dos scripts de `scripts/`, em `node:test`. |
| `pnpm typecheck` | `tsc --noEmit` em todos os pacotes. A web compila contra o tipo das rotas da API. |
| `pnpm test` | `pnpm test:scripts` e depois o Vitest em todos os pacotes, um por vez. |
| `pnpm build` | Bundle da API (`apps/api/dist`) e build da web (`apps/web/dist`). |
| `pnpm db:generate` | Gera o SQL de uma migration a partir do esquema Drizzle. |
| `pnpm db:migrate` | Aplica as migrations pendentes no banco da API. |

O CI (`.github/workflows/ci.yml`) roda em todo pull request e em todo push em `development` e na `main`, em quatro jobs, com os nomes em inglês que aparecem na tela do pull request: "Lint, types, tests and build", com os passos de `pnpm verify` e Postgres e Valkey como service containers; "Architecture model", que valida o modelo de arquitetura; "Rust (fmt, clippy and tests)", que só passa a conferir algo quando existir um crate; e "Container images", que constrói as imagens de `api` e `web` e confere que elas sobem. Um segundo workflow (`.github/workflows/pr-format.yml`, "Pull request format") confere a origem e o destino do pull request, a descrição, a proteção dos testes, as dependências novas e o formato dos commits; as regras estão em `docs/README.md`. Um terceiro (`.github/workflows/stale-branches.yml`, "Stale branches report") roda toda semana e relata numa issue as branches paradas, sem apagar nada. Um quarto (`.github/workflows/vendor-skills.yml`, "Vendor skills report") roda toda semana e relata numa issue as skills de fornecedores que mudaram na origem e as revisões com mais de 90 dias, sem atualizar nada (ADR-0018). Os padrões de código, o check de cada um e o que os checks não barram estão no ADR-0015.

## Branches

Todo trabalho sai de `development`, a branch padrão, numa branch curta (`feat/<issue>-<slug>`, `fix/…`, `chore/…`, `docs/…`, `spike/…`) e volta para ela por pull request. A `main` é a versão promovida: só recebe de `development`, por pull request, quando um épico fecha ou quando o fundador decide. A branch do pull request é apagada no merge. O porquê está no ADR-0016.

## Estrutura de pastas

```
apps/
  api/            API em Hono: HTTP e, mais adiante, SSE. Casca de transporte, sem regra de negócio.
  web/            Web app em React + Vite + Tailwind + shadcn/ui.
  run-worker/     Lugar reservado: worker de execução durável (Temporal).
  connectors/     Lugar reservado: worker de sincronização de fontes externas.
packages/
  contracts/      Formatos de requisição, resposta e evento em Zod, usados pela web e pela API.
  domain/         Regras de negócio, casos de uso e acesso ao banco. Não conhece Hono.
    migrations/   SQL das migrations, gerado pelo Drizzle Kit e revisado.
rust/             Lugar reservado: workspace Cargo do núcleo de dados e do cofre de credenciais.
tests/            Setup compartilhado dos testes de integração.
scripts/          Comando de desenvolvimento e checagens.
docs/             Mapa da documentação, decisões de arquitetura (adr/) e glossário.
architecture/     Modelo de arquitetura em LikeC4.
docker/           Arquivos de apoio do compose.yaml.
```

Quem pode importar quem:

- `contracts` só importa `zod`.
- `domain` importa `contracts`, Drizzle, `pg` e o cliente Redis. Não importa Hono nem os apps.
- `api` importa a API pública de `domain`, `contracts` e Hono. Não fala com o banco direto.
- `web` importa `contracts` e o tipo das rotas da API (`import type` de `@agora/api/client`), e chama a API com o cliente tipado do Hono, sem geração de código. Mudar um formato em `contracts` quebra a checagem de tipos dos dois lados até os dois serem ajustados.

O Biome (`noRestrictedImports`) e o `pnpm check:deps` barram o que sai disso.

## Stack

| Tema | Escolha | Motivo |
| --- | --- | --- |
| Runtime | Node.js 24 | É o que o SDK do Temporal para TypeScript suporta oficialmente; o worker de execução vai rodar nele. |
| Framework da API | Hono, sobre o adaptador para Node | API separada da web, leve, com rotas tipadas reaproveitadas pelo cliente. |
| Contratos e validação | Zod no pacote compartilhado + cliente tipado do Hono | Um formato só para validar na API e tipar na web; a documentação OpenAPI sai dos mesmos formatos. |
| Acesso ao Postgres | Drizzle, com o driver `pg` | Consultas tipadas próximas do SQL; o log das Rooms precisa de transações e locks escritos à mão. |
| Bancos | Um por serviço, no mesmo servidor no início | Isola os dados de cada serviço sem dobrar a operação. |
| Repositório | Um só: pnpm workspaces + workspace Cargo | Uma mudança que toca web e API é um único pull request. |
| Testes | Vitest, com Postgres e Valkey reais em contêiner | Banco simulado não detecta erros de lock e de concorrência. |
| Lint e formatação | Biome | Rápido e aceita regras próprias do projeto. |
| Hospedagem | Adiada | Depende de créditos; nada no código pode amarrar a uma nuvem. |

Versões em uso: TypeScript 7, Hono 4, Zod 4, Vitest 5, Biome 2, React 19, Vite 8, Tailwind 4, Postgres 18 e Valkey 9.1 (imagem `valkey/valkey:9.1-alpine`; o patch acompanha as correções de segurança). O Drizzle está na 0.45 (com Drizzle Kit 0.31), a última versão estável: a 1.0 ainda é pré-lançamento (`rc`) e fica para quando sair.

Os pacotes TypeScript não têm passo de compilação entre si: cada um exporta os arquivos `.ts`, e o Node 24 os executa direto. Só a imagem da API usa um bundle.

## Um banco por serviço

Cada serviço é dono do seu banco Postgres e o conhece por uma variável de ambiente própria. Nenhum serviço lê ou grava nas tabelas de outro: eles conversam por HTTP.

- Hoje só existe o banco da API, `agora_api`, no endereço da variável `API_DATABASE_URL`.
- No início todos os bancos ficam no mesmo servidor Postgres. Separar depois é trocar o endereço na variável, sem mudar código.
- Localmente, o servidor do `compose.yaml` já nasce com o banco da API criado (`docker/postgres/init/01-create-databases.sql`). Um serviço novo ganha ali o seu banco e, no `.env.example`, a sua variável (por exemplo `CONNECTORS_DATABASE_URL`).
- O Valkey guarda só estado efêmero (presença, "digitando", distribuição de eventos entre instâncias). A fonte da verdade é o Postgres.

## Migrations

O esquema é descrito em Drizzle, nos arquivos `<módulo>.schema.ts` de `packages/domain`, reunidos em `packages/domain/src/schema.ts`. `pnpm db:generate` gera o SQL em `packages/domain/migrations/`; alguém lê o SQL, e é o arquivo revisado que vale.

`pnpm db:migrate` aplica os arquivos pendentes na ordem do nome, um arquivo por transação, e registra cada um na tabela de controle `agora_migrations`. Rodar de novo não faz nada. Um arquivo já aplicado não pode ser editado: o comando compara o conteúdo e recusa. Um arquivo que precisa rodar fora de transação (`CREATE INDEX CONCURRENTLY`) começa com a linha `-- agora:no-transaction`. Na máquina de desenvolvimento, o comando também cria o banco se ele ainda não existir.

A migration inicial é vazia de domínio: depois dela só existe a tabela de controle.

## Configuração

Toda a configuração chega por variáveis de ambiente; o `.env` é só uma conveniência local e não é versionado. O `.env.example` lista todas, com valores que só servem para o `compose.yaml` local.

| Variável | Quem usa | Obrigatória | Para quê |
| --- | --- | --- | --- |
| `API_DATABASE_URL` | API | sim | Endereço do banco da API. |
| `REDIS_URL` | API | sim | Endereço do Valkey (o esquema da URL continua `redis://`). |
| `PORT` | API | não (3000) | Porta HTTP. |
| `LOG_LEVEL` | API | não (`info`) | `debug`, `info`, `warn` ou `error`. |
| `API_ORIGIN` | web | na imagem, sim | Para onde `/api` é encaminhado. |
| `WEB_PORT` | web, em desenvolvimento | não (5173) | Porta do Vite. |
| `TEST_DATABASE_ADMIN_URL`, `TEST_REDIS_URL` | testes | sim | Postgres (com permissão de criar bancos) e Valkey dos testes. |
| `POSTGRES_PORT`, `REDIS_PORT` | `compose.yaml` | não | Portas publicadas na sua máquina, só em `127.0.0.1`. |

A API valida as variáveis ao subir. Se faltar uma obrigatória, ela não sobe e a mensagem diz o nome: `Invalid environment: API_DATABASE_URL is required`.

## Imagens de contêiner

Cada serviço tem a sua imagem, construída a partir da raiz do repositório, e sobe só com variáveis de ambiente. Nada depende de um provedor de nuvem.

```bash
docker build -f apps/api/Dockerfile -t agora-api .
docker build -f apps/web/Dockerfile -t agora-web .

docker run -e API_DATABASE_URL=... agora-api node dist/migrate.mjs   # aplica as migrations
docker run -p 3000:3000 -e API_DATABASE_URL=... -e REDIS_URL=... agora-api
docker run -p 8080:8080 -e API_ORIGIN=http://<endereço-da-api>:3000 agora-web
```

A imagem da web serve os arquivos estáticos com nginx e encaminha `/api` para `API_ORIGIN`, de modo que o navegador sempre fala com uma origem só.

## Observabilidade

A API escreve uma linha JSON por evento na saída padrão. Toda requisição recebe um id, devolvido no cabeçalho `x-request-id` e repetido em cada linha de log daquela requisição. Erros não tratados são registrados com stack e com o id, e a resposta sai sem detalhes internos. `GET /health` é a sonda: 200 com Postgres e Redis no ar, 503 dizendo qual deles está fora. O conteúdo das mensagens das Rooms não vai para os logs.

## Para agentes de código

- `AGENTS.md` traz as instruções sempre válidas.
- `.agents/skills/` traz os padrões de desenvolvimento, carregados sob demanda: as nossas skills e três skills de fornecedores (Temporal, shadcn e LikeC4), copiadas e travadas em `vendor.lock.json`. `.claude/skills` é um link para a mesma pasta.
- `.mcp.json` liga o servidor MCP do shadcn pelo CLI do `pnpm-lock.yaml` (`pnpm --filter @agora/web exec shadcn mcp`). Ele precisa de `pnpm install` feito e de Node 24.
- `docs/README.md` é o mapa da documentação: decisões de arquitetura (`docs/adr/`), glossário (`docs/GLOSSARY.md`), modelo de arquitetura (`architecture/`) e modelo de pull request.
