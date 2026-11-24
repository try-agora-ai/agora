# Documentação das bibliotecas

Índice da documentação oficial de cada biblioteca que usamos. As versões em uso estão nos `package.json`; o que um agente lembra destas APIs pode ser de outra versão. Onde o endereço termina em `llms.txt`, o arquivo lista as páginas.

Leia a página da biblioteca antes de usar uma API que você não viu neste repositório. Onde divergem, valem nesta ordem: ADR aceita, skill do Ágora (`arquitetura`, `testes`), a skill do fornecedor (`temporal-developer`, `shadcn`, `likec4-dsl`, as do Better Auth) e, por fim, esta documentação.

## Backend e Library

- Hono **4**, não 5 https://hono.dev/llms.txt
- Zod 4 https://zod.dev/llms.txt
- Drizzle **0.45**, não a 1.0 dos guias "v1", e migrations só pelo nosso aplicador https://orm.drizzle.team/llms.txt
- Postgres 18 https://www.postgresql.org/docs/18/
- Node 24 `https://nodejs.org/docs/latest-v24.x/api/<módulo>.md`
- Bun, só o gerenciador de pacotes e o bundler (`bun install`, `bun run`, `bun build`), nunca o runtime (ADR-0019) https://bun.com/llms.txt
- Temporal https://docs.temporal.io/llms.txt (página + `.md`; skill `temporal-developer`)
- pi https://github.com/earendil-works/pi (`packages/agent/README.md`, `packages/ai/README.md`)
- OpenAI https://developers.openai.com/api/llms.txt
- Better Auth **1.7**, com o plugin organization; só no adaptador (ADR-0020) https://better-auth.com/llms.txt (skills `better-auth-best-practices`, `better-auth-security-best-practices`, `organization-best-practices`)
- OpenTelemetry https://opentelemetry.io/llms.txt
- pgvector **0.8** https://github.com/pgvector/pgvector (README: HNSW, filtros e varredura iterativa)
- Notion https://developers.notion.com/llms.txt
- Google Drive: página de https://developers.google.com/workspace/drive/api + `.md.txt`
- MCP TypeScript SDK **2.4** (`@modelcontextprotocol/client`, e o `server` só no fake dos testes), spec 2026-07-28, não o `@modelcontextprotocol/sdk` 1.x; só no adaptador (ADR-0063) https://ts.sdk.modelcontextprotocol.io/v2/ e a spec https://modelcontextprotocol.io/specification/2026-07-28
- Linear MCP https://linear.app/docs/mcp
- Stripe, pela API REST com `fetch` e sem SDK, versão `2025-03-31.basil` fixa no adaptador (ADR-0150) https://docs.stripe.com/llms.txt; webhooks e assinatura em https://docs.stripe.com/webhooks

## Núcleo em Rust (`rust/`)

As versões estão em `rust/crates/*/Cargo.toml` e no `rust/Cargo.lock`, escolhidas para o Rust 1.90.

- axum **0.8** https://docs.rs/axum/0.8
- sqlx **0.8**, não a 0.9 (pede Rust 1.94), e sem as macros de consulta conferidas em compilação https://docs.rs/sqlx/0.8
- schemars **1**, JSON Schema 2020-12 https://docs.rs/schemars/1
- tiktoken-rs, tokenizador cl100k https://docs.rs/tiktoken-rs
- OpenTelemetry **0.33** (`opentelemetry`, `opentelemetry_sdk`, `opentelemetry-otlp`) e tracing-opentelemetry 0.34 https://docs.rs/opentelemetry_sdk/0.33
- json-schema-to-zod, no script `scripts/core-schemas.mjs`, gerando Zod 4 https://github.com/StefanTerdell/json-schema-to-zod

## Web e ferramentas

- React 19 https://react.dev/llms.txt
- Vite 8 https://vite.dev/llms.txt
- Tailwind 4 https://tailwindcss.com/docs
- shadcn https://ui.shadcn.com/llms.txt (skill `shadcn`)
- Radix `https://www.radix-ui.com/primitives/docs/components/<nome>.md`
- Vitest 5 https://vitest.dev/llms.txt
- Playwright 1.64 https://playwright.dev/docs/intro (jornadas de `e2e/`, ADR-0041)
- Biome 2 `bun run biome explain <regra>`
- LikeC4 https://likec4.dev/llms.txt (skill `likec4-dsl`)
- GitHub Actions https://docs.github.com/llms.txt
- Docker https://docs.docker.com/llms.txt

## Figma, opcional

O Figma e o Code Connect não são obrigatórios: a tela nova é montada e aprovada no `agora-design-system` ([ADR-0065](adr/0065-tela-nova-validada-navegando-no-agora-design-system.md)). O que segue serve a quem quiser ler o arquivo de registro ou responder um comentário nele.

- MCP remoto oficial e OAuth: https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/
- Skills oficiais: https://github.com/figma/mcp-server-guide. Não são instaladas no repositório: o MCP as serve como recurso, `skill://figma/<nome>/SKILL.md`, na versão do servidor, e se carrega `figma-use` antes de um `use_figma` e `figma-design-to-code` antes de um `get_design_context`. Lidas em 2026-10-15: nenhuma executa shell ao carregar (sem injeção `!` de comando nem `allowed-tools`); as ferramentas MCP do corpo só são chamadas durante a tarefa.
- Code Connect: https://developers.figma.com/docs/code-connect/; a documentação o oferece no Professional com uma biblioteca e um framework ativos, mas a Figma recusou o mapeamento no PR #120, e ele não é usado (ADR-0065).
- Cota do MCP no plano Professional, assento Full: "Up to 200 per day, 10 per minute", compartilhada entre os agentes; ferramentas que escrevem no Figma, como `add_code_connect_map`, `create_new_file`, `generate_figma_design`, e `whoami` são isentas. Fonte: https://developers.figma.com/docs/figma-mcp-server/rate-limits-access/, consultada em 2026-10-15.
- Comentários: https://developers.figma.com/docs/rest-api/comments-endpoints/; credencial REST, recorte por seção e comandos em [DESIGN.md](DESIGN.md#figma-opcional).
- Decisão: [ADR-0065](adr/0065-tela-nova-validada-navegando-no-agora-design-system.md), que substitui o ADR-0022, o ADR-0023 e o ADR-0028. Nomes, tokens e o fluxo da tela nova: [DESIGN.md](DESIGN.md).

### Claude Code

O `.mcp.json` versionado já declara `figma` como HTTP remoto. Em um clone novo, abra `claude` na raiz, aceite o servidor do projeto e use `/mcp` → `figma` → autenticar. O navegador abre o OAuth da Figma: entre na conta que tem acesso ao arquivo de `docs/DESIGN.md` e autorize. Reinicie a sessão se as ferramentas não aparecerem. `claude mcp get figma` deve mostrar o URL oficial; `/mcp` confirma a conexão. Não adicione headers com tokens ao JSON.

### Codex

O Codex usa TOML, não lê o `.mcp.json` do Claude Code. Na máquina de cada agente:

```bash
codex mcp add figma --url https://mcp.figma.com/mcp
codex mcp login figma
codex mcp get figma
```

O primeiro comando grava a configuração pessoal. Para escopo só do projeto, use `.codex/config.toml` em um projeto confiável, com o conteúdo abaixo, e faça o mesmo login. Credenciais OAuth ficam no armazenamento do cliente, fora dos arquivos versionados. Referência: [MCP no Codex](https://developers.openai.com/codex/extend/mcp).

```toml
[mcp_servers.figma]
url = "https://mcp.figma.com/mcp"
```

Depois do login, reabra o agente para carregar o servidor. Em sessão sem navegador, o fundador faz o OAuth em uma sessão com navegador antes da prova; não envie o personal access token de comentários para o MCP.

### Prova de leitura

Se precisar conferir o acesso, carregue nos dois clientes `figma-design-to-code` e peça `get_design_context` para o mesmo link de componente, com screenshot. Exemplo conferido na #85: [Conversation / Mention chip, Kind=Agent](https://www.figma.com/design/LbWnGY1tdO9Iy66enamdfS?node-id=356-12357), `fileKey=LbWnGY1tdO9Iy66enamdfS`, `nodeId=356:12357`. A resposta contém `@Atlas` em DM Sans Medium 14 px, altura de linha 21 px. Registre o cliente, o id e a saída onde a conferência foi pedida. `get_metadata` sozinho não prova o contexto visual do componente.

Por que não instalar as skills oficiais: a cópia de `figma-use` conferida em 2026-10-15 (upstream `f278942`) traz seis U+200D em `references/plugin-api-standalone.d.ts`, que o `check:skills` barra, e a cópia de fornecedor não é editada à mão. O carregamento pelo MCP evita a cópia e acompanha o servidor.
