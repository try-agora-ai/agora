# ADR-0001: O backend TypeScript roda em Node.js 24 e a API é escrita em Hono

Status: aceita; o runtime não muda, mas o Bun instala as dependências e faz o bundle da imagem da API, e o `bun install` não confere o `engines` (ADR-0019)
Data: 2026-10-10
Origem: #6

## Contexto

O backend tem uma API (HTTP e, depois, SSE) e um worker de execução durável sobre o Temporal. O SDK do Temporal para TypeScript só tem suporte oficial em Node.js 20, 22 e 24. A web é uma aplicação Vite separada, então a API não precisa de um framework que também renderize páginas.

## Decisão

- API e workers rodam em Node.js 24, a mesma versão nos dois, fixada em `.nvmrc`.
- A API é escrita em Hono 4, sobre o adaptador `@hono/node-server`.
- O Node executa os arquivos `.ts` direto, sem passo de compilação entre pacotes. Por isso o código usa só sintaxe de tipos que pode ser apagada (`erasableSyntaxOnly`).
- O servidor Hono (`hono` e `@hono/node-server`) só é importado em `apps/api`. A web importa apenas `hono/client`, para o cliente tipado (ADR-0002). O domínio e os contratos não conhecem o framework.

## Alternativas rejeitadas

- **Bun ou Deno como runtime:** o worker do Temporal é experimental no Bun e não é suportado no Deno.
- **Node.js 26:** ainda não estava na lista de versões suportadas pelo Temporal na data da decisão.
- **Fastify:** maduro, mas o cliente tipado não vem junto e os testes pedem mais montagem. Fica como saída se o Hono mostrar problema de tipos ou de instrumentação.
- **NestJS:** muita cerimônia e uso de decorators, que conflita com a sintaxe apagável.
- **Next.js como backend:** conexões longas e workers pedem um processo próprio; a web já é uma aplicação separada.

## Consequências

- O handler é uma função de requisição para resposta: os testes chamam `app.request()` sem abrir porta.
- As rotas ficam encadeadas, porque é da cadeia que sai o tipo usado pelo cliente da web (ADR-0002).
- Não se usa `enum`, namespace com código nem decorators.
- Trocar de versão do Node depende do calendário do Temporal, não só do nosso.

## Como é conferido

- `.nvmrc` (24) é a referência. `pnpm verify` e `pnpm dev` começam por `pnpm check:node` (`scripts/check-node.mjs`), que para com erro se o Node em uso não for o do `.nvmrc` (conferido com Node 18 e Node 22; teste em `scripts/check-node.test.mjs`).
- `pnpm install` não recusa outra versão do Node (conferido com Node 18 e Node 22, no pnpm 12.4.1): o campo `engines` da raiz e o `engineStrict` de `pnpm-workspace.yaml` só barram dependência que não aceita o Node em uso. Fora do `pnpm verify` e do `pnpm dev`, a versão é convenção.
- O CI instala o Node a partir do `.nvmrc`; as imagens partem de `node:24-alpine`.
- `erasableSyntaxOnly` em `tsconfig.base.json`, conferido por `pnpm typecheck`.
- A regra `noRestrictedImports` do Biome e `pnpm check:deps` barram Hono em `packages/domain` e em `packages/contracts`. Nada confere que a web importa só `hono/client`: fica para a revisão.
- O worker (`apps/run-worker`) ainda não existe: a parte "mesma versão nos dois" passa a ser conferida quando ele for criado.

## Quando rever

Quando o Temporal listar suporte oficial ao Node.js 26, ou se o tipo das rotas do Hono deixar o editor lento ou `pnpm typecheck` acima de um minuto.

## Em linguagem simples

Escolhemos a versão do Node que a peça de execução dos agents suporta oficialmente e um framework de API pequeno, já usado por um produto parecido com o nosso. O custo é baixo: são ferramentas gratuitas e comuns. O risco é ficarmos presos a essa versão do Node até o fornecedor da execução durável liberar a seguinte; a troca, quando vier, é simples.
