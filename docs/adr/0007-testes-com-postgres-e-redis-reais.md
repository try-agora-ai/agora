# ADR-0007: Os testes rodam em Vitest, com Postgres e Redis reais e um banco por worker

Status: aceita; onde diz Redis, o servidor passou a ser o Valkey; no CI, Valkey 9.1 em vez de Redis 8 (ADR-0017)
Data: 2026-10-10
Origem: #6. O desenho do setup (banco por worker, sem rollback) foi decidido por delegação do fundador e pode ser revisto.

## Contexto

O comportamento que mais importa no Ágora é de concorrência: a ordem dos eventos de uma Room, travas de linha, idempotência por constraint. Esse comportamento só existe com várias conexões de verdade ao Postgres. Um banco simulado, ou um teste preso a uma única conexão, passa sem nunca disputar a trava.

## Decisão

- Vitest em todos os pacotes TypeScript.
- A maioria dos testes é de integração, contra Postgres e Redis reais: os do `compose.yaml` na máquina e service containers no CI.
- O setup cria um banco modelo com as migrations reais e copia um banco por worker do Vitest (`agora_test_<pacote>_w<N>`). Cada worker tem também o seu prefixo de chaves no Redis.
- As tabelas são esvaziadas com `TRUNCATE` antes de cada teste. Não se usa transação com rollback por teste.
- Só se simula o que é de terceiros (modelos, login, email), por um fake da nossa interface.
- Teste de unidade é obrigatório para as políticas de acesso.

## Alternativas rejeitadas

- **Transação com rollback por teste:** é mais rápida, mas põe o teste inteiro numa conexão só; um teste de trava passa sem disputar a trava.
- **Banco em memória ou simulado (PGlite, mocks do driver):** não reproduz travas entre conexões.
- **Um banco só para todos os workers:** os testes em paralelo apagam os dados uns dos outros.
- **`node:test` como runner do produto:** menos recursos de mock, de relógio falso e de relatório. Continua em uso nos scripts de `scripts/`, que não têm dependências.

## Consequências

- Rodar testes exige `pnpm infra:up`.
- A suíte é mais lenta do que seria com mocks; por isso o dia a dia roda um arquivo ou um pacote por vez.
- O banco de desenvolvimento nunca é tocado: o setup recusa rodar fora de um banco com `_test_` no nome.
- Uma transação esquecida aberta por um teste vira erro no teste seguinte, não travamento.

## Como é conferido

- `tests/global-setup.ts` e `tests/setup.integration.ts` criam o banco modelo e o banco de cada worker; `packages/domain/src/testing/worker.ts` recusa banco que não seja de teste e faz o `TRUNCATE` com `lock_timeout`.
- O CI (`.github/workflows/ci.yml`, passo "Testes") roda a suíte com Postgres 18 e Redis 8 como service containers.
- O Biome barra `.only` e `.skip` (`noFocusedTests`, `noSkippedTests`).
- "Sem transação com rollback" e "só se simula o que é de terceiros": só revisão, com apoio da skill `testes`.
- As políticas de acesso ainda não existem; o teste de unidade obrigatório entra com o primeiro módulo `policy`.

## Quando rever

Se a suíte completa passar de alguns minutos e a causa for o `TRUNCATE`, ou se o Vitest deixar de suportar o que o SDK de teste do Temporal exige.

## Em linguagem simples

Os testes usam um banco de dados de verdade, igual ao de produção, em vez de uma imitação. Só assim eles pegam os erros que aparecem quando duas pessoas fazem algo ao mesmo tempo, que são os mais graves para um chat. O custo é os testes demorarem um pouco mais. O risco é pequeno: se ficarem lentos demais, há como acelerar sem abrir mão do banco real.
