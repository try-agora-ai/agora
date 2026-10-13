# Documentação das bibliotecas

Índice da documentação oficial de cada biblioteca que usamos. As versões em uso estão nos `package.json`; o que um agente lembra destas APIs pode ser de outra versão. Onde o endereço termina em `llms.txt`, o arquivo lista as páginas.

A regra de quando ler e a precedência (ADR e skill nossa vencem a documentação e a skill do fornecedor) estão no [`AGENTS.md`](../AGENTS.md) da raiz e no [ADR-0018](adr/0018-skills-de-fornecedores-copiadas-e-travadas.md).

## Backend e Library

- Hono **4**, não 5 https://hono.dev/llms.txt
- Zod 4 https://zod.dev/llms.txt
- Drizzle **0.45**, não a 1.0 dos guias "v1", e migrations só pelo nosso aplicador https://orm.drizzle.team/llms.txt
- Postgres 18 https://www.postgresql.org/docs/18/
- Node 24 `https://nodejs.org/docs/latest-v24.x/api/<módulo>.md`
- Temporal https://docs.temporal.io/llms.txt (página + `.md`; skill `temporal-developer`)
- pi https://github.com/earendil-works/pi (`packages/agent/README.md`, `packages/ai/README.md`)
- OpenAI https://developers.openai.com/api/llms.txt
- WorkOS https://workos.com/docs/llms.txt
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
- Biome 2 `pnpm biome explain <regra>`
- LikeC4 https://likec4.dev/llms.txt (skill `likec4-dsl`)
- GitHub Actions https://docs.github.com/llms.txt
- Docker https://docs.docker.com/llms.txt
