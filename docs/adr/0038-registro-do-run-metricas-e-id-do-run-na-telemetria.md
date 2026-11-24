# ADR-0038: O run guarda o que gastou na própria linha ao fim de cada tentativa, e a telemetria leva o id do run em todo span e as métricas dos runs

Status: proposta
Data: 2026-10-16
Origem: #22. Complementa o ADR-0033 (telemetria por OTLP/HTTP, pacote único) e o ADR-0036 (o gasto do run nos detalhes do heartbeat). Emendado pela #332 (2026-10-23): o trace e o id do run atravessam até o Core. Emendado pelo [ADR-0145](0145-tabela-de-precos-nossa-e-caminho-de-cobranca-do-run.md) (#1313): o custo sai da nossa tabela de preços, e o Run grava também o caminho de cobrança. Emendado pelo [ADR-0148](0148-evento-de-uso-por-chamada-ao-modelo-do-run.md) (#1321): além da escrita por tentativa, cada chamada ao modelo grava um evento de uso.

## Contexto

O ADR-0036 guarda o gasto do run (passos, tempo ativo e custo) nos detalhes do heartbeat da activity do modelo: dura enquanto o run dura e some depois. A #22 pede que todo run terminado guarde duração, passos, tokens, custo estimado, modelo, versão do agent, quem pediu e estado final; que o Owner consulte isso em Manage → Runs; que todo span de um run leve `agora.run.id`, inclusive os automáticos; métricas de runs por estado, duração, custo e tokens; e um alerta de custo diário do workspace. O Run Worker está no staging (#189), e outra issue (#37) mexe ao mesmo tempo no módulo de runs e na activity do modelo.

## Decisão

- **O registro mora na linha do `run`.** Cinco colunas novas, todas `NOT NULL DEFAULT 0`: `steps`, `active_ms`, `input_tokens`, `output_tokens` e `cost_micro_usd` (inteiros, como no ADR-0036). O modelo e a versão vêm de `agent_version`, que não muda depois de criada; a duração é `finished_at - created_at`, da fila ao fim. Nenhuma tabela nova.
- **Quem grava é o turno do modelo, ao fim de cada tentativa.** `generateRunReply` grava num `finally`, saia a tentativa como sair (resposta, limite, falha do provedor, cancelamento). Os passos, o tempo ativo e o custo são o total do run que o heartbeat já carrega de tentativa em tentativa; a escrita usa `greatest`, porque uma tentativa que o Temporal já abandonou pode escrever depois da seguinte. Os tokens são da tentativa e se somam; os de cache contam como entrada, como no span do modelo. O workflow não muda: a activity grava o que já sabia, e o resultado das activities, que fica no histórico, continua o mesmo. Por isso não há `patched()`.
- **O Owner lê pela API.** `GET /runs` (contrato em `packages/contracts/src/workspace-runs.ts`), decidido por `canSeeRuns` (só Owner, como All rooms; o membro recebe 403), filtrado por período (`created_at`), Room, agent e estado, em páginas por cursor (`created_at` e id, do mais novo ao mais velho), com o total de runs e de custo de tudo o que passa no filtro. O índice `(workspace_id, created_at desc, id desc)` serve à lista.
- **`agora.run.id` em todo span do run.** Um processador de spans do `packages/telemetry` copia o id do contexto para cada span na abertura (`inRun`), e um interceptador de activity do Run Worker põe nesse contexto o id do workflow quando ele é o de um run (`run_…`), antes do interceptador do OpenTelemetry: o span da activity, o do modelo e os do `pg` saem com o id. Os spans dos workflows nascem no sandbox do Temporal, que nenhum processador vê abrir; a barreira de saída tira o id do `workflowId` que o sink copia neles. Só um id de run (`run_` e um UUID) sai com esse nome; nenhum atributo nosso se chama `run_id`, que é do interceptador.
- **O trace e o id do run atravessam até o Core (#332).** O `fetch` continua sem instrumentação; quem chama o Core (API, Run Worker, Connectors) põe nos cabeçalhos o que `traceHeaders` do `packages/telemetry` dá: o `traceparent` (e o `tracestate`) do span ativo e, dentro de um run, um `baggage` com só `agora.run.id`; nenhuma outra entrada do baggage sai. O Core abre o span da rota como filho do span de quem chamou, e um processador de spans dele copia o `agora.run.id` do baggage para todo span aberto na chamada, só quando o valor é um id de run (`run_` e um UUID): o baggage é texto livre e não entra em span de outro jeito. O Core lê o `baggage` com um parser próprio, que guarda só o `agora.run.id` válido, e não pelo `BaggagePropagator` do SDK: este registra num warning o cabeçalho inteiro que não consegue ler, antes de qualquer validação e até numa requisição sem token, e o warning iria para o stdout e para a exportação.
- **A barreira vale para todo exportador.** `safeSpanExporters` filtra os spans uma vez e entrega o resultado a cada exportador registrado; o `startTelemetry` passa por ela.
- **Métricas por OTLP, no mesmo endpoint.** `agora.run.count` (por estado e desfecho), `agora.run.duration` (segundos), `agora.run.cost` (dólares, por workspace e modelo) e `agora.run.token.usage` (por tipo e modelo), registradas pela activity que termina o run, a partir do registro. O leitor exporta a cada minuto e no encerramento; a exportação não espera nada do run.
- **Alerta de custo diário por log.** Ao terminar um run, o domínio soma o custo dos runs que o workspace pediu no dia (UTC); passado `RUN_DAILY_COST_ALERT_USD` (US$ 20 de partida), loga `workspace daily run cost above threshold` uma vez por dia e workspace, marcada num conjunto do Valkey que expira. O Grafana alerta sobre a linha, como já faz com `run stuck`.
- **SQL só parametrizado.** O `check:patterns` recusa SQL montado por concatenação, por template sem o `sql` do Drizzle ou por `sql.raw` de algo que não seja uma constante; nome de tabela constante e identificador escapado pelo driver passam.
- **Replay de históricos gravados.** `apps/run-worker/src/workflows/histories/` guarda históricos dos workflows gravados com e sem os interceptadores do OpenTelemetry (`bun run histories:record`), e um teste os repete com os interceptadores ligados e desligados. O interceptador fica fixado na versão do SDK, e um teste confere.

## Alternativas rejeitadas

- **Tabela `run_record` ligada ao run:** uma junção a mais na lista e uma segunda escrita no fim, sem dado que não caiba na linha.
- **Gravar o registro no fim, pelo workflow, com o gasto no resultado da activity:** mudaria o resultado gravado no histórico e o código do workflow, com `patched()` no staging, e a tentativa que falha não devolve resultado nenhum.
- **Gravar a cada chamada ao modelo (rejeitada também no ADR-0036 para os limites):** uma escrita por passo; uma por tentativa basta, e o heartbeat cobre o que uma tentativa morta deixa.
- **Tokens no heartbeat, como o custo:** mudaria o formato do heartbeat e os testes do ADR-0036, ao mesmo tempo que a #37 os altera; a soma por tentativa só perde os tokens de um worker morto no meio da chamada, cujo custo o heartbeat ainda guarda.
- **Alerta só no Grafana, sobre a métrica de custo por workspace:** depende de regra configurada fora do repositório e sem teste; a linha de log tem teste e o limiar é configuração nossa.
- **Coletor OpenTelemetry com o destino por configuração (a recomendação do texto da issue):** o ADR-0033 já decidiu pelo OTLP direto ao Grafana Cloud, sem coletor.

## Consequências

- ADR-0072 (#520): spans por trecho do commit ao post e tempos do primeiro e último token no span do modelo, sem conteúdo; assinaturas novas usam activities novas, com replay dos históricos anteriores.

- Os runs terminados antes da #22 ficam com zero nas colunas novas.
- Um worker que morre no meio de uma chamada perde os tokens dela no registro; passos, tempo e custo ficam, pelo heartbeat.
- Uma activity repetida depois de terminar o run conta o run duas vezes nas métricas; o alerta não se repete.
- Os spans da requisição da API que cria os runs não levam `agora.run.id`: uma mensagem pode pedir vários runs. O Valkey e o `fetch` continuam sem instrumentação (ADR-0033), então não há spans automáticos deles para levar o id.
- Uma mudança que altere o histórico de um workflow precisa gravar históricos novos e manter os antigos repetindo (`patched()`); o teste de replay acusa a que não fizer isso.

## Como é conferido

- `apps/run-worker/src/workflows/run-record.wf.test.ts`: o run terminado grava passos, tokens, custo, modelo, versão, quem pediu e estado; o limite e a falha gravam o código.
- `packages/domain/src/modules/runs/list-workspace-runs.int.test.ts`, `report-finished-run.int.test.ts`, `packages/domain/src/modules/policy/can-see-runs.unit.test.ts` e `apps/api/src/routes/runs.routes.int.test.ts`: lista, filtros, páginas, total, 403 ao membro, isolamento entre workspaces, a escrita atrasada de uma tentativa, o alerta uma vez por dia.
- #332: `rust/crates/core/tests/trace_context.rs` (a busca, a indexação e a remoção no trace de quem chama, sob o span dele; o `agora.run.id` só quando é id de run; nem a consulta nem outra entrada do baggage num span; um `baggage`, um `traceparent` ou um `tracestate` malformado, com ou sem token, não chega ao stdout, aos logs exportados nem aos spans), `packages/telemetry/src/trace-headers.unit.test.ts`, os testes dos clientes do Core (`core-library-index.adapter.int.test.ts`, `http-core-client.adapter.int.test.ts`), `apps/run-worker/src/telemetry.int.test.ts` (a busca do agent chega ao Core com o span da tool e o id do run) e o passo 4 de `e2e/library-na-room.spec.ts` (o span da busca no Core é filho do span da tool, no mesmo trace, com `agora.run.id`).
- `apps/run-worker/src/telemetry.int.test.ts`: todo span do run, os do `pg` inclusive, com `agora.run.id`, e nenhum `run_id`; as métricas chegam ao receptor OTLP; com o coletor pendurado, o run termina e o worker sai em menos de 5 s com código 0. `apps/api/src/telemetry.int.test.ts`: o mesmo encerramento na API.
- `packages/telemetry/src/safe-span-exporter.unit.test.ts` (o id do run e o segundo exportador) e `run-metrics.unit.test.ts` (as métricas).
- `scripts/check-code-patterns.test.mjs` (SQL montado) e `apps/run-worker/src/workflows/replay.wf.test.ts` (replay e versão fixada).
- `apps/web/src/screens/Manage.runs.test.tsx`: a tela Runs do Owner, os filtros, "Load more", vazio, falha, e o membro sem Runs.

## Quando rever

Quando houver tools (mais de uma chamada por tentativa, e o detalhe de cada passo pedir uma tabela), quando o volume de runs pedir agregação fora do Postgres, ou quando o alerta precisar de mais de um limiar por workspace.

## Em linguagem simples

Cada pedido a um agent passa a deixar um registro: quanto tempo levou, quantos passos deu, quantos tokens usou, quanto custou, com qual modelo e como terminou. O Owner do workspace vê esses registros numa tela nova, Runs, em Manage, com filtros e o total do período. A ferramenta de monitoramento recebe, de cada pedido, o número do run em todos os registros técnicos, para seguir um problema do começo ao fim, e contadores de runs, tempo, custo e tokens. Se um workspace gastar mais que um limite num dia, fica registrado um alerta. Nada do que as pessoas escrevem entra em nada disso.
