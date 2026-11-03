# ADR-0088: Os testes compartilham o worker entre arquivos

Status: aceita (2026-11-03)
Data: 2026-11-03
Origem: #819, épico #816

## Contexto

Cada arquivo de teste recarregava o app num processo novo. No domínio, 43% do tempo agregado era esse preparo; na web, 41% era carregar módulos e montar o jsdom. Nos Connectors e no Run Worker o custo estava em outro lugar: cada worker do Temporal criado por um teste compilava os workflows de novo, 274 e 139 vezes por execução.

## Decisão

- `integrationTest()` e a web rodam com `isolate: false`. O worker do Vitest fica vivo entre os arquivos. `integrationTest(nome, { isolate: true })` existe para o pacote em que isso custar mais do que ganha. `contracts` e `telemetry` seguem isolados: rodam em menos de 1 s, e os testes de `telemetry` registram provedores globais.
- `tests/reset-after-file.ts`, depois de cada arquivo, devolve `process.env`, os valores de `globalThis`, os stubs e o relógio. O que ele não alcança é regra da skill `testes`, em "O que um teste precisa limpar".
- Os helpers de teste dos Connectors e do Run Worker compilam os workflows uma vez por worker do Vitest, como o build da imagem. Testes que passam `workflowsPath` a um worker próprio (replay, históricos antigos) continuam compilando.
- `fsModuleCache` guarda as transformações entre execuções nos pacotes com banco. A web fica de fora: o CSS do app é gerado a partir de outros arquivos, e a chave do cache não veria a mudança.
- `typecheck` roda os pacotes em paralelo. Os testes seguem um pacote por vez no `verify`, e `WORKERS` continua em 4: 8 workers não mostraram ganho claro no domínio.

## Alternativas rejeitadas

- Isolar por arquivo com `test.projects`: dois conjuntos de bancos por pacote, e quebra a configuração gerada pelo teste de mutação.
- `vi.resetModules()` depois de cada arquivo: recarrega tudo e devolve o custo que se queria tirar.
- Corrigir os 30 contadores da telemetria que guardam o primeiro uso: é código de produção mudando só por causa do teste. `routeMetricsToTests` resolve no helper.

## Consequências

Um teste pode herdar estado de outro arquivo, e a falha aparece longe da causa e depende da ordem. Hook no nível de um módulo importado só vale no primeiro arquivo do worker. O hook não alcança protótipos, chaves `Symbol` de `globalThis` nem ouvintes: um substituto de protótipo de que uma regra depende é atribuído antes de cada teste, em `apps/web/src/testing/setup.ts`. Um processo vivo também mostra o que o isolamento escondia: um follow deixado aberto falhava depois que o processo já tinha morrido.

## Como é conferido

`scripts/reset-after-file.test.mjs` roda dois arquivos no mesmo processo, com e sem o hook. Ele é a garantia do hook: `src/testing/` e `tests/` ficam fora do teste de mutação (ADR-0075). `packages/domain/src/testing/deps.int.test.ts` confere a ordem de fechamento do `fetch` falso, e `packages/telemetry/src/testing/metrics.unit.test.ts`, o contador guardado de um arquivo anterior.

## Quando rever

Quando um vazamento custar mais do que o tempo ganho, ou se o `fsModuleCache` servir uma transformação velha.
