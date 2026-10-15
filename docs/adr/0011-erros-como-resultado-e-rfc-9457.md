# ADR-0011: O domínio devolve erros como resultado em objeto simples, e a API responde erros no formato RFC 9457

Status: aceita
Data: 2026-10-10
Origem: #6. Decidida por delegação do fundador; pode ser revista.

## Contexto

Uma falha esperada (a Room não existe, o nome já está em uso) precisa ser tratada por quem chamou. Um bug ou uma queda de infraestrutura não. Os resultados dos casos de uso também atravessam o Temporal, que os serializa como JSON. A web precisa decidir o que mostrar a partir de um código estável, não de um texto.

## Decisão

- Função de domínio que pode falhar por regra de negócio devolve um resultado em objeto simples: `{ ok: true, value }` ou `{ ok: false, error: { code } }`. Sem classes e sem métodos.
- Função que não pode falhar devolve o valor direto.
- Bug, invariante quebrada e infraestrutura fora viram exceção, que sobe até o `onError` da API ou até a activity.
- A API responde todo erro por um único helper, `problem()`, no formato RFC 9457 (`application/problem+json`), com um `code` de uma lista fechada em `packages/contracts`.
- A web decide pelo `code`. `title` e `detail` são texto para gente.
- Todo `switch` sobre `error.code` termina em `assertNever`.

## Alternativas rejeitadas

- **Exceção para erro de negócio:** o tipo da função não mostra o que pode falhar, e o chamador esquece de tratar.
- **Biblioteca de `Result` com classes e métodos (neverthrow e similares):** a instância chega do outro lado do Temporal sem os métodos.
- **Formato de erro próprio na API:** a RFC 9457 já é um padrão, com espaço para os nossos campos.
- **Erro identificado pelo texto da mensagem:** muda com qualquer revisão de texto.

## Consequências

- O chamador é obrigado pelo tipo a olhar `ok` antes de usar o valor.
- Um código de erro novo quebra a compilação em todo `switch` que não o trata.
- `try/catch` só em adaptador de terceiro; em volta de caso de uso ele transforma bug em erro de negócio.
- A resposta de erro não leva detalhes internos; leva o `requestId` para achar o log.

## Como é conferido

- A parte da API está implementada: `apps/api/src/http/problem.ts` e a lista `ProblemCode` em `packages/contracts/src/problem.ts`.
- Testes: `apps/api/src/routes/example.routes.int.test.ts` ("rota que não existe responde 404 no formato de erro"), `apps/api/src/http/observability.int.test.ts` ("erro não tratado vira 500 no formato de erro") e `apps/api/src/http/client-errors.int.test.ts` (JSON malformado e `HTTPException` 4xx preservam status e `code`, sem log de erro; `HTTPException` 5xx continua como erro interno).
- **Falta no código:** o tipo `Result`, os helpers `ok`/`err` e `assertNever` ainda não existem em `packages/domain`; os dois casos de uso atuais não têm erro de negócio. Entram com o primeiro caso de uso que pode falhar (#9).
- `HTTPException` 4xx lançada pelo Hono responde por `problem()` com o status dela e o `code` da lista: 400 → `validation_failed`, 401 → `unauthorized`, 404 → `not_found`, 413 → `payload_too_large` e os demais 4xx → `bad_request`, sem log de erro.
- "Erro HTTP só por `problem()`" é só revisão.

## Quando rever

Se os casos de uso passarem a encadear muitos resultados e o código ficar ilegível sem uma biblioteca, ou quando houver API pública que peça um catálogo de erros documentado.

## Em linguagem simples

Quando algo dá errado de um jeito previsto, o sistema devolve um código fixo dizendo o que foi, e a tela escolhe a mensagem certa a partir dele. Quando é um defeito de verdade, o erro é registrado e a pessoa vê só um aviso genérico, sem detalhes internos. Não há custo. O risco é baixo: seguimos um padrão público para o formato dos erros.
