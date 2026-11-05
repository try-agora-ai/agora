# Ágora

Workspace colaborativo em que pessoas e agents de IA trabalham juntos em Rooms.

O trabalho é organizado em Milestones (entregas apresentáveis), épicos (etapas demonstráveis) e issues no GitHub. O [mapa da documentação](docs/README.md) leva às regras e aos guias; [DEVELOPMENT](docs/DEVELOPMENT.md) explica o ambiente e a validação de cada entrega.

## Como rodar

Você precisa de [Node.js 24](https://nodejs.org) (a versão está em `.nvmrc`), que roda tudo; do [Bun](https://bun.com) na versão de `packageManager` do `package.json`, que instala as dependências e faz o bundle da API (ADR-0019); e de Docker com `docker compose`. Em outra versão do Node, `bun run verify` e `bun run dev` param logo no início com um aviso. Os scripts do `package.json` rodam sempre com `bun run <script>`: `bun test` e `bun build` são ferramentas do próprio Bun, não os nossos scripts.

```bash
bun install
bun run dev
```

O `bun run dev` faz tudo, nesta ordem:

1. cria o `.env` a partir do `.env.example`, se ele não existir (e acrescenta as variáveis que faltarem num `.env` que já existe, sem mexer nas outras);
2. sobe Postgres, Valkey e o servidor de desenvolvimento do Temporal com `docker compose` e espera os três ficarem prontos (a interface do Temporal fica em `http://localhost:8233`);
3. aplica as migrations no banco da API;
4. sobe a API em `http://localhost:3000` e a web em `http://localhost:5173`, as duas recarregando a cada mudança, e o run worker, que executa os runs dos agents. O worker não recarrega sozinho (o SDK do Temporal cai com `node --watch`): depois de mudar o código dele, reinicie o `bun run dev`. Sem uma `OPENAI_API_KEY` de verdade no `.env`, todo run termina com erro na chamada ao modelo.

Abra `http://localhost:5173`: sem sessão aparece a página de entrada, com Google e Microsoft; depois do login, a criação do workspace no primeiro acesso ou a página inicial do workspace. Com os valores `set-me` do `.env.example` os botões levam à página de erro do provedor; para entrar de verdade, cadastre os clientes OAuth (veja [Configuração](docs/DEVELOPMENT.md#configuração)). Para conferir a API direto: `curl -i http://localhost:3000/health`.

Entrar sem OAuth, subir com a Library, encerrar, trocar portas e usar um git worktree estão em [Como rodar em detalhe](docs/DEVELOPMENT.md#como-rodar-em-detalhe).

## Estrutura de pastas

```
apps/
  api/            API em Hono: HTTP e SSE. Casca de transporte, sem regra de negócio.
  web/            Web app em React + Vite + Tailwind + shadcn/ui.
  run-worker/     Worker de execução durável (Temporal).
  connectors/     Sincronização de fontes externas.
packages/
  contracts/      Formatos de requisição, resposta e evento em Zod, usados pela web e pela API.
  domain/         Regras de negócio, casos de uso e acesso ao banco. Não conhece Hono.
    migrations/   SQL das migrations, gerado pelo Drizzle Kit e revisado.
rust/             Workspace Cargo: o Core (núcleo de dados, crates/core) e o cofre de credenciais (crates/credentials).
tests/            Setup compartilhado dos testes de integração.
e2e/              Jornadas de ponta a ponta no navegador (Playwright), o provedor de modelos simulado da demonstração e as fontes simuladas da Library.
scripts/          Comando de desenvolvimento e checagens.
docs/             Mapa da documentação, decisões de arquitetura (adr/) e glossário.
architecture/     Modelo de arquitetura em LikeC4.
docker/           Arquivos de apoio do compose.yaml.
design/           Histórico do fluxo anterior de telas (ADR-0065).
experiments/      Código de investigação, fora do workspace.
```

Guias locais: [Run Worker](apps/run-worker/README.md), [Connectors](apps/connectors/README.md) e [Rust](rust/README.md). A estrutura do sistema está no [modelo de arquitetura](architecture/README.md).

## Configuração

Toda a configuração chega por variáveis de ambiente, e o `.env.example` lista todas. Quem usa cada uma e se ela é obrigatória estão em [Configuração](docs/DEVELOPMENT.md#configuração).

## Onde achar o resto

| Quero… | Fica em |
| --- | --- |
| Ver o produto funcionando, com dados de demonstração | [Demonstração do épico Room viva](docs/DEVELOPMENT.md#demonstração-do-épico-room-viva) |
| Testar, validar e conhecer os comandos e checks | [Como testar](docs/DEVELOPMENT.md#como-testar) |
| Entender branches e destinos de pull request | [ADR-0016](docs/adr/0016-modelo-de-branches-development-e-main.md) |
| Conhecer a stack, quem importa quem e os bancos | [Stack](docs/DEVELOPMENT.md#stack), [Quem importa quem](docs/DEVELOPMENT.md#quem-importa-quem) e [Um banco por serviço](docs/DEVELOPMENT.md#um-banco-por-serviço) |
| Gerar e aplicar migrations | [Migrations](docs/DEVELOPMENT.md#migrations) |
| Construir as imagens e observar a API | [Imagens de contêiner](docs/DEVELOPMENT.md#imagens-de-contêiner) e [Observabilidade](docs/DEVELOPMENT.md#observabilidade) |
| Operar o staging | [Staging](docs/staging.md) |
| Achar qualquer outro documento | [Mapa da documentação](docs/README.md) |

## Para agentes de código

- [`AGENTS.md`](AGENTS.md) traz as instruções sempre válidas.
- O [catálogo de skills](.agents/skills/README.md) traz os padrões de desenvolvimento, carregados sob demanda. `.claude/skills` é um link para a mesma pasta.
- O [mapa da documentação](docs/README.md) leva às [decisões de arquitetura](docs/adr/README.md), ao [glossário](docs/GLOSSARY.md), ao [modelo de arquitetura](architecture/README.md) e ao modelo de pull request.
