# ADR-0092: O e2e roda só na noturna até existir um servidor dedicado de CI

Status: aceita
Data: 2026-11-04
Origem: #842 (decisão literal do fundador em 2026-11-04)

## Contexto

O CI local divide a máquina com os autores, e o e2e é sua etapa mais lenta. O fundador decidiu: "vamo tirar a necessidade de fazer e2e toda hora vou subir esse fim semana uma servidor dedicado para rodar testes ci etc selfhosted ai voltamos a colocar mais isso".

## Decisão

- Os planos por caminho do `local-ci` e do `verify:changed` não executam e2e, inclusive quando mudam specs ou helpers. Os demais passos ficam como estão; o pre-push continua com lint e tipos, sem executar jornadas.
- O `fullPlan` da noturna continua com todo o e2e. A promoção para a `main` continua exigindo `nightly` verde no commit exato, e os portões do ADR-0087 continuam valendo.
- Specs, mapa de seleção e a dependência da jornada de permissões em `library-na-room` ficam preservados para a volta. O comando manual `bun run test:e2e <spec>` continua disponível.

## Alternativas rejeitadas

- **Manter a seleção de e2e por PR:** contraria a decisão explícita do fundador.
- **Apagar specs ou o mapa:** encarece a volta e retira a cobertura da noturna.

## Consequências

A validação cotidiana fica mais curta. Um PR pode quebrar uma jornada e só a noturna pega. O servidor dedicado e a volta do e2e aos PRs ficam para uma entrega posterior.

## Como é conferido

`scripts/ci-plan.test.mjs` confere planos por caminho sem e2e e plano completo com todo o e2e; `scripts/verify-changed.test.mjs` confere a verificação do autor sem jornadas; `scripts/ci-local.test.mjs` confere a integração com o plano do PR. O comando manual e os portões são preservados por revisão do diff.

## Quando rever

Quando o servidor dedicado de CI estiver disponível, com nova entrega para devolver o e2e aos PRs.

## Em linguagem simples

Os testes que percorrem o produto inteiro deixam de atrasar cada entrega e continuam rodando à noite. Os outros controles continuam. O custo é descobrir algumas quebras só depois de juntar o trabalho; os testes permanecem prontos para voltar à rotina quando houver uma máquina dedicada.
