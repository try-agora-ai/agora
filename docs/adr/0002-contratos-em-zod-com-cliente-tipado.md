# ADR-0002: Os contratos são schemas Zod num pacote compartilhado, e a web usa o cliente tipado do Hono

Status: aceita
Data: 2026-10-10
Origem: #6

## Contexto

A web e a API mudam juntas e são escritas por agentes de código. Quando o formato de uma requisição ou resposta muda de um lado só, o erro precisa aparecer na compilação, não em produção. Os serviços em Rust (ADR-0012) também terão contratos com o lado TypeScript.

## Decisão

- Os formatos de requisição, resposta, evento e erro são schemas Zod em `packages/contracts`. Esse pacote só importa `zod`.
- A API valida a entrada com esses schemas (`validate()` em `apps/api/src/http/validate.ts`).
- A web chama a API com o cliente tipado do Hono (`hc<AppType>`), importando só o tipo das rotas (`import type` de `@agora/api/client`). Não há geração de código.
- O cliente tipado só tipa. A web confere o status e valida a resposta com os mesmos schemas.
- Os tipos trocados com os serviços em Rust são gerados a partir do Rust, não escritos à mão dos dois lados.

## Alternativas rejeitadas

- **Camada de contrato separada (oRPC, ts-rest):** contrato mais explícito, mas é uma camada e uma dependência a mais, de projetos mais novos.
- **tRPC:** não gera OpenAPI e serve mal a clientes que não são TypeScript.
- **Cliente gerado a partir de OpenAPI:** exige um passo de geração entre a API e a web, que hoje vivem no mesmo repositório.
- **Tipos mantidos à mão entre TypeScript e Rust:** é a dívida que a Dust carrega, com milhares de linhas sincronizadas manualmente.

## Consequências

- Mudar um formato em `packages/contracts` quebra a checagem de tipos da API e da web até as duas serem ajustadas.
- A checagem de tipos da web compila o código-fonte da API e do domínio para resolver `AppType`; um erro de tipo no domínio também quebra a web.
- Uma rota registrada fora da cadeia de `createApp` some do cliente tipado sem erro.
- Enquanto a web for o único cliente, a API não tem `/v1`.

## Como é conferido

- `pnpm typecheck`: a web compila contra `AppType`.
- `pnpm check:deps` confere que `zod` é a única entrada de `dependencies` de `packages/contracts` e que a web não tem `@agora/api` nem `@agora/domain` em `dependencies`. A regra `noRestrictedImports` do Biome barra, em `packages/contracts`, uma lista de imports conhecidos (`@agora/*`, `hono`, `drizzle-orm`, `pg`, `@redis/*`, `node:*`).
- Isso não garante "só `zod`": import por caminho relativo para outro pacote, pacote declarado em `devDependencies` e pacote fora da lista do Biome passam hoje. Fechar esses furos é a issue #30.
- Testes: `apps/api/src/routes/example.routes.int.test.ts` ("responde no formato do contrato") e `apps/web/src/App.test.tsx` ("resposta fora do contrato é tratada como erro, não exibida").
- A geração de tipos a partir do Rust ainda não existe, porque não há nenhum crate. Entra com o primeiro serviço em Rust.

## Quando rever

Quando existir um cliente que não seja a web deste repositório (API pública, aplicativo), ou se o tipo `AppType` deixar o editor lento.

## Em linguagem simples

O "formulário" que a tela e o servidor trocam é escrito uma vez só e usado pelos dois lados. Se um lado mudar e o outro não, o sistema acusa antes de ir ao ar. Não custa nada além do que já usamos. O risco é a tela e o servidor ficarem amarrados um ao outro: quando houver outro tipo de cliente, será preciso publicar esse formulário de um jeito mais formal.
