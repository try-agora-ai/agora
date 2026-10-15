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
- Better Auth **1.7**, com o plugin organization; só no adaptador (ADR-0020) https://better-auth.com/llms.txt (skills `better-auth-best-practices`, `better-auth-security-best-practices`, `organization-best-practices`, `create-auth`)
- OpenTelemetry https://opentelemetry.io/llms.txt
- Qdrant https://qdrant.tech/llms.txt
- Notion https://developers.notion.com/llms.txt
- Google Drive: página de https://developers.google.com/workspace/drive/api + `.md.txt`

## Web e ferramentas

- React 19 https://react.dev/llms.txt
- Vite 8 https://vite.dev/llms.txt
- Tailwind 4 https://tailwindcss.com/docs
- shadcn https://ui.shadcn.com/llms.txt (skill `shadcn`)
- Radix `https://www.radix-ui.com/primitives/docs/components/<nome>.md`
- Vitest 5 https://vitest.dev/llms.txt
- Biome 2 `bun run biome explain <regra>`
- LikeC4 https://likec4.dev/llms.txt (skill `likec4-dsl`)
- GitHub Actions https://docs.github.com/llms.txt
- Docker https://docs.docker.com/llms.txt
