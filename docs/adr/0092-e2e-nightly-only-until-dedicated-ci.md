# ADR-0092: O e2e roda só na noturna até existir um servidor dedicado de CI

Status: aceita; emendada pelo #1086 (o e2e volta, em CI dedicado, a cada push na `development`)
Data: 2026-11-04
Origem: #842 (decisão literal do fundador em 2026-11-04)

## Contexto

O CI local divide a máquina com os autores, e o e2e é sua etapa mais lenta. O fundador decidiu: "vamo tirar a necessidade de fazer e2e toda hora vou subir esse fim semana uma servidor dedicado para rodar testes ci etc selfhosted ai voltamos a colocar mais isso".

## Decisão

- Os planos por caminho do `local-ci` e do `verify:changed` não executam e2e, inclusive quando mudam specs ou helpers. Os demais passos ficam como estão; o pre-push continua com lint e tipos, sem executar jornadas.
- O `fullPlan` da noturna continua com todo o e2e. A promoção para a `main` continua exigindo `nightly` verde no commit exato, e os portões do ADR-0087 continuam valendo.
- Specs, mapa de seleção e a dependência da jornada de permissões em `library-na-room` ficam preservados para a volta. O comando manual `bun run test:e2e <spec>` continua disponível.

## Emenda (#1086): o e2e roda a cada push na `development`, em shards

Data: 2026-11-18. Parte do CI rápido (direcionamento do fundador de 2026-11-17).

O CI dedicado chegou: o `ci.yml` roda nos runners da Blacksmith (ADR-0130), fora da máquina dos autores.

- **Todo push na `development` roda todo o e2e**, no job `End-to-end journeys`, em 4 shards. Cada shard sobe a sua stack e recebe arquivos de spec inteiros, repartidos pela duração medida de cada um (`scripts/e2e-shards.mjs`, com os segundos de uma execução real em `e2e/durations.json`): o `--shard` do Playwright reparte por contagem de testes e deixava um shard vazio enquanto outro levava 375 s. A jornada que usa dados de outra na mesma stack vai no mesmo shard, depois dela (`E2E_PREREQUISITES` em `scripts/ci-plan.mjs`: as permissões usam as conexões da Library, #839). Todo spec que o Playwright acha em `e2e/`, subpastas inclusive, entra num shard; um spec sem medida conta como o mais lento medido; um shard vermelho não para os outros, e cada um guarda os traces da falha num artefato próprio.
- **O resultado vira o status `nightly` do commit** (ADR-0087, emenda do #1086), com a suíte inteira. O nome fica: é o status que a promoção confere.
- **Em pull request, nada muda.** O e2e continua fora do plano por caminho do `local-ci`, do `verify:changed` e do `ci.yml` num pull request; a volta aos pull requests é outra entrega.
- **Sem nova tentativa no Actions.** Uma jornada que falha deixa o shard vermelho; a quarentena só vale para a noturna local (#1087).

Medida antes desta emenda (execuções 44410167020 e 44380410582 do `ci.yml`, push na `development`): o job único de e2e levou 1092 a 1287 s, cerca de 4,5 min para subir a stack e 16 a 20 min para as 152 jornadas, num worker; o resto da suíte termina em cerca de 4,5 min.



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
