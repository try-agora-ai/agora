# ADR-0148: Cada chamada ao modelo de um Run grava um evento de uso imutável, idempotente pela tentativa e pela chamada

Status: proposta
Data: 2026-11-24
Origem: #1321, fatia 4 do épico #1317 (discovery `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing.md`, §3.2, §3.3 e fatia 2 da §9). Emenda o [ADR-0038](0038-registro-do-run-metricas-e-id-do-run-na-telemetria.md) (uma escrita por tentativa) e se apoia no [ADR-0036](0036-limites-e-falhas-do-run-sem-post-e-linha-ate-dispensar.md), no [ADR-0037](0037-desfechos-do-run-cancelado-stream-inativo-e-uso-desconhecido.md) e no [ADR-0145](0145-tabela-de-precos-nossa-e-caminho-de-cobranca-do-run.md).

## Contexto

O débito em créditos (fatia 6 do épico) cobra cada uso pelo custo real vezes o multiplicador. Hoje o Run grava o gasto somado na própria linha, uma vez por tentativa (ADR-0038). Não há registro por chamada ao modelo, e o cache e o raciocínio não ficam no banco. Sem isso não dá para debitar chamada a chamada, conciliar com a fatura do provedor nem medir o "Run típico" que calibra a reserva da admissão. A activity do modelo pode ser repetida (falha do provedor, stream parado, worker morto), e o workflow é reexecutado em replay.

## Decisão

- **Tabela `usage_event` no módulo `billing`**, no banco da API, ao lado do razão de créditos ([ADR-0146](0146-razao-de-creditos-no-banco-da-api.md)). Uma linha por uso que custa; nesta fatia, só `source = 'run'`, uma por chamada ao modelo de um Run. Guarda workspace, Run, agent, Room, quem pediu, modelo, tokens de entrada, de cache lido, de cache escrito, de saída e de raciocínio, custo em micro-dólar (ADR-0036), versão do preço e caminho de cobrança (ADR-0145), o multiplicador vigente, se o uso é conhecido e a posição da chamada. Nunca conteúdo (ADR-0014).
- **Imutável.** Um gatilho recusa `UPDATE` e `DELETE`, como no `audit_entry`. Correção é lançamento no razão, nunca o evento alterado.
- **Idempotente pela chave `run_<id>:attempt:<tentativa>:call:<n>`**, com índice único `(workspace_id, idempotency_key)` e `ON CONFLICT DO NOTHING`. A tentativa é a execução da activity no Temporal: id da execução do workflow, id da activity e número da tentativa. Replay não executa activity, então não grava nada. Cada nova tentativa grava só as chamadas que de fato fez, que o provedor de fato cobrou.
- **Uma escrita por chamada, fora do caminho da chamada.** O `afterModelCall` do runtime (ADR-0036) dispara o insert e segue; a próxima chamada não espera. Toda escrita termina antes do registro do gasto da tentativa (ADR-0038), e uma escrita que falhou falha a tentativa. Medido: cerca de 0,9 ms por insert no Postgres local, p95 1,1 ms. A escrita em lote no heartbeat não é necessária.
- **Uso desconhecido (ADR-0037).** A chamada que o sinal abortou grava evento com `usage_known = false`, custo zero e a entrada enviada estimada: as faixas do contexto na primeira chamada e, depois, o que a chamada anterior leu e escreveu. O preço do desconhecido é decisão do débito. Um abort sem requisição em curso não grava evento.
- **Worker morto e escrita que falhou.** O heartbeat do turno do modelo passa a levar a tentativa, as chamadas feitas, a entrada estimada da próxima, se há uma requisição em curso ao provedor (de `onModelTiming("request")` até o uso ser ouvido) e as chamadas cujo evento não se viu gravado, com o uso que tinham (`pending`). Quem lê esse heartbeat (a próxima tentativa, ou o `endRun` depois da última) grava os pendentes com a chave original. Se o worker morreu com o turno aberto, grava como desconhecida a requisição em curso e qualquer chamada anterior cujo evento morreu com ele. Sem requisição em curso (uma ferramenta rodando, o contexto sendo lido), não grava chamada nenhuma. A mesma chave faz os dois leitores gravarem uma vez só.
- **O workflow não muda.** A tentativa vem do contexto da activity, e o heartbeat é da activity. Por isso não há `patched()`.
- **Leitura agregada por workspace.** Por modelo: Runs, chamadas, chamadas de uso desconhecido e médias por chamada de entrada, cache, saída e raciocínio, só sobre as chamadas de uso conhecido. Fica no comando do operador `bun run ops:usage <workspace_…> [desde]`, sem rota nem tela.
- **Observabilidade:** contador `agora.billing.usage_events` por `agora.usage.source` e `agora.usage.known`, e a linha de log `usage event recorded`, só com ids e esses valores.
- **Sem chave estrangeira para `run`.** O módulo `runs` importa o `billing` para gravar, e o `billing` não importa o `runs`. O Run nunca é apagado (ADR-0024). As chaves para Room, agent e membro do workspace ficam.

## Alternativas rejeitadas

- **Esperar o insert antes da próxima chamada:** a perda possível sobe só de "a chamada em curso" para "a chamada em curso e uma escrita de 1 ms", que o leitor do heartbeat já cobre como desconhecida. Esperar somaria a latência a cada passo do Run.
- **Escrita em lote no heartbeat:** junta várias chamadas numa escrita, mas o heartbeat é limitado pelo Temporal e chega atrasado; um worker morto perderia todas as chamadas do lote, não só a aberta. Fica para quando a medida pesar.
- **Chave pelo número do passo do Run (`spent.steps`):** o passo conta também ferramentas e é restaurado do heartbeat, que pode estar atrasado. Duas chamadas reais poderiam cair na mesma chave, e uma delas sumiria.
- **Chave só com o número da tentativa do Temporal:** uma geração refeita (#305) ou retomada (#386) é outra activity e recomeça a contagem de tentativas; sem o id da activity e da execução, duas chamadas diferentes teriam a mesma chave.

## Consequências e riscos

- A soma dos eventos de uso conhecido de um Run é o `run.cost_micro_usd`. Com chamada desconhecida, o Run e os eventos dizem que o custo está incompleto.
- Um worker que perde a rede sem morrer pode gravar o evento conhecido de uma chamada depois que o leitor do heartbeat a gravou como desconhecida. Vale a primeira escrita, e a conciliação mede o erro.
- Os eventos crescem com cada chamada. O índice por `(workspace_id, run_id)` e por `(workspace_id, occurred_at)` atende o débito e a leitura agregada. Arquivamento fica para quando o volume pedir.
- A estimativa da entrada de uma chamada abortada pode ficar abaixo do real, porque o resultado das ferramentas não entra na conta. É declarada como estimativa (`usage_known = false`).

## Como é conferido

- **Tabela:** idempotência sob concorrência, uso desconhecido, recusa de `update` e `delete`, dois workspaces e a leitura agregada (`packages/domain/src/modules/billing/usage-events.int.test.ts`); migration (`migrate.int.test.ts`).
- **Run:** um evento por chamada, soma igual ao custo do Run, caminho pela assinatura, chamada abortada, canário sem conteúdo no evento e no log, chamadas perdidas gravadas uma vez, isolamento (`packages/domain/src/modules/runs/run-usage-events.int.test.ts`).
- **Workflow:** retry do turno sem duplicar e replay sem gravar (`run-record.wf.test.ts`); worker morto na próxima tentativa e na última (`worker-failure.wf.test.ts`).
- **Contador:** `packages/telemetry/src/usage-metrics.unit.test.ts`. **Comando:** `apps/api/src/usage-profile-command.int.test.ts`.
