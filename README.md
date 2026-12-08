# Ágora

**Pessoas e agentes. Um só time.**

A Ágora é uma plataforma para criar **agentes colaborativos** de IA. Eles trabalham com pessoas e outros agentes para construir estratégias, tomar decisões e executar tarefas em conjunto. A visão é que os agentes contribuam por iniciativa própria e deem continuidade ao trabalho entre conversas, reuniões e ferramentas.

## Como funciona

- **Rooms** são conversas compartilhadas de trabalho. Nelas, a equipe troca mensagens, adiciona agents e pode chamá-los com `@nome` para que respondam na conversa.
- **Agents** são criados na Library, onde recebem instruções e Skills reutilizáveis. Podem consultar fontes e usar Tools para agir em outros serviços, conforme as permissões e aprovações aplicáveis.
- **Collections** reúnem conhecimento de arquivos e de serviços que a equipe conectou. Juntas, formam um segundo cérebro coletivo que dá contexto às contribuições dos agents.

## Demonstração

Na demo **Room viva**, duas pessoas planejam um lançamento na mesma Room. Elas pedem ao `@Atlas` um resumo do que combinaram e uma lista dos próximos passos. O roteiro roda localmente com dados fictícios e um provedor de modelos simulado. [Passo a passo da demo](docs/DEVELOPMENT.md#demonstração-do-épico-room-viva).

## Como rodar

Use Node.js 24 (indicado em `.nvmrc`), o Bun na versão de `packageManager` no `package.json` e Docker com `docker compose`. Rode os comandos abaixo na raiz do repositório.

```bash
bun install
bun run dev
```

O `bun run dev` prepara o `.env` a partir de `.env.example`, sobe Postgres, Valkey e Temporal, aplica as migrations e inicia a web, a API e o run worker. Abra `http://localhost:5173`. Para conferir a API, execute `curl -i http://localhost:3000/health`.

No `.env`, configure os clientes OAuth para entrar com Google ou Microsoft e `OPENAI_API_KEY` para executar agents com o provedor padrão. Para testar as telas com dados de exemplo, use o login local de desenvolvimento. [Configuração](docs/DEVELOPMENT.md#configuração) · [Login local](docs/DEVELOPMENT.md#entrar-sem-oauth-só-na-sua-máquina).

Para trabalhar com Collections e importar conteúdo na sua máquina, use `bun run dev:library`. [Como rodar em detalhe](docs/DEVELOPMENT.md#como-rodar-em-detalhe).

## Estrutura de pastas

```
apps/
  api/              API HTTP e SSE em Hono.
  web/              Web app em React, Vite, Tailwind e shadcn/ui.
  run-worker/       Execução dos runs dos agents com Temporal.
  connectors/       Sincronização de fontes externas.
  call-bridge/      Voz dos agents nas calls das Rooms.
  meeting-gateway/  Integração de áudio com plataformas de reunião.
packages/
  contracts/        Schemas Zod de requisições, respostas e eventos.
  domain/           Regras de negócio, acesso ao banco e migrations.
  telemetry/        Instrumentação compartilhada.
rust/               Core de dados e cofre de credenciais.
tests/              Setup compartilhado dos testes de integração.
e2e/                Jornadas no navegador (Playwright) e serviços simulados da demo.
scripts/            Comandos de desenvolvimento e checagens.
docs/               Guias, decisões de arquitetura (ADRs) e glossário.
architecture/       Modelo de arquitetura em LikeC4.
docker/             Arquivos de apoio do Docker Compose.
design/             Histórico do fluxo de telas (ADR-0065).
experiments/        Código de investigação.
```

[Run Worker](apps/run-worker/README.md) · [Connectors](apps/connectors/README.md) · [Rust](rust/README.md) · [Modelo de arquitetura](architecture/README.md)

## Onde achar o resto

| Quero… | Fica em |
| --- | --- |
| Aprender a usar Rooms, Agents, Library e Tools | [Guia do produto](apps/run-worker/help/README.md) |
| Testar, validar e conhecer os comandos e checks | [Como testar](docs/DEVELOPMENT.md#como-testar) |
| Entender branches e destinos de pull request | [ADR-0016](docs/adr/0016-modelo-de-branches-development-e-main.md) |
| Conhecer a stack, quem importa quem e os bancos | [Stack](docs/DEVELOPMENT.md#stack), [Quem importa quem](docs/DEVELOPMENT.md#quem-importa-quem) e [Um banco por serviço](docs/DEVELOPMENT.md#um-banco-por-serviço) |
| Gerar e aplicar migrations | [Migrations](docs/DEVELOPMENT.md#migrations) |
| Construir as imagens e observar a API | [Imagens de contêiner](docs/DEVELOPMENT.md#imagens-de-contêiner) e [Observabilidade](docs/DEVELOPMENT.md#observabilidade) |
| Operar o staging | [Staging](docs/staging.md) |
| Consultar termos e decisões do projeto | [Glossário](docs/GLOSSARY.md) e [decisões de arquitetura](docs/adr/README.md) |

O trabalho de desenvolvimento é organizado em Milestones, épicos e issues no GitHub. [Mapa da documentação](docs/README.md) · [Fluxo de issues](docs/agents/issue-tracker.md).

## Para agentes de código

- Convenções do repositório. [AGENTS.md](AGENTS.md).
- Padrões de desenvolvimento usados sob demanda. [Catálogo de skills](.agents/skills/README.md).
