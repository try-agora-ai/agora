# Alertas de produção

Este documento descreve os alertas mínimos que avisam o fundador quando o Ágora para de funcionar para os clientes (#1078): o que cada regra observa, o limite de cada uma, como aplicá-las no Grafana Cloud e como ensaiá-las no staging. As regras ficam em [`infra/grafana/alert-rules.json`](../infra/grafana/alert-rules.json). O script [`scripts/grafana-alerts.mjs`](../scripts/grafana-alerts.mjs) as converte, para cada ambiente, no formato da API de provisionamento do Grafana. A decisão está no [ADR-0131](adr/0131-alertas-de-producao-como-regras-do-grafana-versionadas.md).

## Como funciona

- Todas as regras são do Grafana (Grafana-managed) e leem só o que a telemetria já envia (ADR-0014, ADR-0033): métricas no Mimir (`grafanacloud-prom`), logs no Loki (`grafanacloud-logs`) e os checks HTTP do Synthetic Monitoring.
- Cada regra é filtrada pelo ambiente. As métricas são cruzadas com `target_info{deployment_environment_name="<ambiente>"}` por `job` e `instance`, e os logs usam o rótulo `deployment_environment_name`. O cruzamento só isola o ambiente se cada processo tiver o seu `instance`, que vem de `service.instance.id`:
  - os processos Node geram um id aleatório na partida (`telemetryResource`);
  - no Core e na Credentials, `service.instance.id` precisa estar em `OTEL_RESOURCE_ATTRIBUTES` (passo 2 de "Aplicar").
- Os grupos levam o ambiente no nome (`runs-production`, `runs-staging`…): o `PUT` substitui o grupo inteiro, e o ensaio não pode apagar as regras de produção.
- O Run Worker põe em zero, na partida, a contagem de cada motivo de falha e a exporta antes de pegar o primeiro Run (`primeFailedRunCounts`, que espera a exportação por até 5 s). Sem isso, um contador cumulativo que já chega ao Grafana valendo 3 não mostra aumento, e as primeiras falhas depois de um deploy não alertariam.
- Título, rótulos e anotações são texto fixo: nenhum template, de modo que nenhum alerta pode levar um valor de rótulo ou de linha de log, muito menos conteúdo de Room. O teste `scripts/grafana-alerts.test.mjs` recusa qualquer `{{`, `$labels` ou `$values`.
- Cada regra leva os rótulos `agora_env=<ambiente>` e `agora_alert=<uid>`. A política de notificação manda `agora_env=production` ao contact point do fundador.
- **Heartbeat.** API, Run Worker e Connectors exportam a cada minuto `agora_process_up` (valor 1, sem atributos), criado por `startTelemetry` em `packages/telemetry`. Um contador só aparece depois do primeiro evento; sem o heartbeat, não há como distinguir um processo ocioso de um parado. No Core, o sinal equivalente é o gauge do sweep do índice, `core_index_write_pending`, gravado a cada 10 min. A Credentials não tem sinal periódico (veja "Lacunas").

## Regras

O tempo até o alerta soma a janela, a pendência (`for`), até 1 min de exportação e até 1 min de avaliação. Cada título abaixo é o `uid` da regra, o mesmo do link `runbook_url` do alerta.

### agora-runs-failing

Runs com falha. Mais da metade dos Runs dos últimos 10 min terminou em `failed` (`agora_run_count_total{agora_run_status="failed"}`), com pelo menos 3 Runs na janela. Limite: > 0.5. Pendência de 2 min. Uma repetição do `model_refused`, com todos os Runs falhando, dispara em até cerca de 13 min. Sem Runs, a regra não dispara.

### agora-api-5xx

API respondendo 5xx. A linha `request completed` da API com `status >= 500`, 5 ou mais em 5 min. Limite: > 4. Sem pendência.

### agora-web-unreachable

Web ou API fora do ar, vistos de fora. É a fração das probes com sucesso, pela média de `probe_success` do check do Synthetic Monitoring `agora-web-<ambiente>` em 3 min, por alvo (`/` e `/api/health`). Limite: < 0.5. Pendência de 2 min. Sem dados, alerta: um check apagado também avisa. A web (nginx) não exporta telemetria, e só este check enxerga 5xx e quedas dela.

### agora-api-down

Processo da API sem heartbeat. Nenhum `agora_process_up{job="agora-api"}` em 5 min. Limite: < 1. Pendência de 5 min. Sem dados, alerta.

### agora-run-worker-down

Run Worker sem heartbeat: ninguém consome os Runs do Temporal. Nenhum `agora_process_up{job="agora-run-worker"}` em 5 min. Limite: < 1. Pendência de 5 min. Sem dados, alerta.

### agora-run-stuck

Run parado na fila. O Run Worker registra a linha `run stuck` para cada Run em `queued` ou `working` há mais de `RUN_STUCK_AFTER_MS` (10 min por padrão). Basta uma em 10 min. Limite: > 0. Cobre o worker vivo que não consome a fila do Temporal; o worker morto é coberto por `agora-run-worker-down`. Um Run em `working` há mais de `RUN_ABANDONED_AFTER_MS` (7 dias por padrão) tem o workflow perdido: o worker o encerra como `failed`, com `timeout` (linha `abandoned run failed`), e ele deixa de aparecer no aviso. Run que se repete no aviso a cada partida do worker sem chegar a esse limite: confira no Temporal o workflow com o id do Run (`run_…`, o `runId` da linha).

### agora-connectors-down

Connectors sem heartbeat: ninguém consome as sincronizações do Temporal. Nenhum `agora_process_up{job="agora-connectors"}` em 5 min. Limite: < 1. Pendência de 5 min. Sem dados, alerta.

### agora-sync-delayed

Sincronizações atrasadas. A linha `sync delayed` dos Connectors marca um lote que falhou além das tentativas (fonte ou Core fora). São 3 ou mais em 15 min. Limite: > 2. Um único atraso pode ser a fonte de um cliente; vários juntos indicam o nosso lado.

### agora-memory-coverage-late

Manutenção da memória atrasada mais de 24 h. É o contador `agora_memory_alert_count_total{agora_memory_reason="coverage_over_24h"}` em 30 min. Limite: > 0.

### agora-memory-stalled

Manutenção da memória parada. Em 6 h, 20 ou mais Runs terminaram e nenhum lote de manutenção teve `agora_memory_outcome="processed"`. Limite: > 0. Pendência de 30 min. Com pouco uso, a regra não dispara.

### agora-library-unavailable

Core ou Credentials fora, vistos pela API. São 3 ou mais respostas "Library indisponível" em 10 min por causa do Core ou da Credentials (`agora_library_unavailable_count_total{agora_library_service=~"core|credentials"}`). Limite: > 2.

### agora-core-down

Core sem sinal. Nenhum `core_index_write_pending{job="agora-core"}` em 20 min (o sweep roda a cada 10 min). Limite: < 1. Pendência de 5 min. Sem dados, alerta. Logo depois de um deploy, o primeiro sweep leva 10 min.

## Aplicar no Grafana Cloud

Faça uma vez por ambiente: `production` para valer e `staging` só para o ensaio. Use um token de service account com papel de Editor, e nunca o cole no repositório.

1. `gcx login` na stack do Ágora. Confira os datasources com `gcx datasources list`: se os uids não forem `grafanacloud-prom` e `grafanacloud-logs`, passe os certos em `--prom-uid` e `--logs-uid`.
2. No Railway, acrescente `service.instance.id=<serviço>-<ambiente>` a `OTEL_RESOURCE_ATTRIBUTES` do `core` e da `credentials` em cada ambiente (por exemplo, `service.instance.id=core-production`). O Rust não gera esse id.

   **Confira os nomes no Explore antes de aplicar.** Eles dependem de como o Grafana Cloud traduz o OTLP:
   - `agora_run_count_total` tem o rótulo `agora_run_status`;
   - `target_info` tem `deployment_environment_name`;
   - os logs da API têm os rótulos `service_name` e `deployment_environment_name` e o campo `status`;
   - o gauge do Core se chama `core_index_write_pending`;
   - `count by (job, instance, deployment_environment_name) (target_info)` mostra um `instance` diferente para cada processo e cada ambiente.

   Se algum nome for diferente, corrija `infra/grafana/alert-rules.json` num pull request.
3. Crie a pasta: `gcx api /api/folders -d '{"uid":"agora-alerts","title":"Agora alerts"}'`.
4. Gere os grupos e aplique cada um com o comando que o script imprime:

   ```sh
   node scripts/grafana-alerts.mjs --env production --out /tmp/agora-alerts-production
   # prints one `gcx api … -X PUT … -d @<file>` per group; run each of them
   ```

   `X-Disable-Provenance: true` deixa as regras editáveis na interface. A fonte da verdade continua sendo o arquivo: mudança de regra entra por pull request e é reaplicada com o mesmo comando.
5. **Contact point.** Em Alerting → Contact points, crie `founder` do tipo Email, com o e-mail do fundador. O endereço fica só no Grafana, não no repositório. Para receber no celular, crie também a integração do Grafana IRM e instale o app Grafana IRM, ou ative as notificações do app de e-mail para esse remetente.
6. **Política.** Em Notification policies, adicione uma rota com `agora_env = production`, contact point `founder`, group by `agora_alert`, group wait de 30s e repeat interval de 4h.
7. **Synthetic Monitoring.** Em Testing & synthetics → Synthetics, crie um check HTTP com job `agora-web-production`, alvos `https://<domínio de produção>/` e `https://<domínio de produção>/api/health`, de 3 probes, com frequência de 1 min. Ele alimenta `agora-web-unreachable`.

## Ensaio no staging

O staging fica desligado por padrão ([`staging.md`](staging.md)). Ligue os serviços e aplique os grupos com `--env staging`. Os grupos de staging (`*-staging`) não tocam nos de produção. Para o ensaio, crie uma rota `agora_env = staging` para o mesmo contact point e um check `agora-web-staging` em `https://staging.tryagora.ai/` e `/api/health`. Cada passo abaixo dispara um alerta. Desfaça cada passo e confirme que o alerta resolve, e anote na #1078 a hora do disparo e a da chegada do e-mail.

| Regra | Como provocar no staging | Desfazer |
| --- | --- | --- |
| `agora-runs-failing` | Troque `OPENAI_API_KEY` do `run-worker` por um valor inválido e envie 3 mensagens a um agent. Todos os Runs falham, como no `model_refused`; confira o tempo até o e-mail (até 15 min). | Volte a chave do cofre e faça redeploy. |
| `agora-api-5xx` | Pare o `Postgres` por cerca de 2 min e recarregue a web algumas vezes. | Suba o `Postgres` e faça redeploy da `api`. |
| `agora-web-unreachable` | Pare o serviço `web` por 5 min. | Suba a `web`. |
| `agora-api-down` | Pare a `api` por 12 min. | Suba a `api`. |
| `agora-run-worker-down` | Pare o `run-worker` por 12 min. | Suba o `run-worker`. |
| `agora-run-stuck` | Defina `RUN_STUCK_AFTER_MS=5000` no `run-worker` e envie uma mensagem a um agent: um Run em `working` por mais de 5 s já gera a linha. | Remova a variável. |
| `agora-connectors-down` | Pare os `connectors` por 12 min. | Suba os `connectors`. |
| `agora-sync-delayed`, `agora-library-unavailable`, `agora-core-down` | Pare o `core` por 25 min. Durante a parada, abra a Library 3 vezes e dispare a sincronização de 3 Connections. | Suba o `core`. |
| `agora-memory-stalled` | Troque `MEMORY_MAINTENANCE_MODEL` do `run-worker` por um modelo inexistente. No Grafana, edite a regra de staging para `>= 1` Run e janela de 1 h, e converse com um agent. | Volte a variável e reaplique o grupo `memory` de staging. |
| `agora-memory-coverage-late` | Não dá para criar eventos de 24 h em minutos. No Grafana, edite a regra de staging para limite `> -1` e confira a chegada: isso testa só a entrega, e a regra continua sem ensaio do disparo real. | Reaplique o grupo `memory` de staging. |

No fim, apague os grupos `*-staging` e o check de staging, ou pause-os, para o staging desligado não alertar.

## Lacunas

- A Credentials parada e ociosa só alerta quando alguém usa a Library (`agora-library-unavailable`). Um heartbeat nela exige mexer em `rust/`.
- A fila do Temporal não é lida diretamente: a integração do Temporal Cloud com o Grafana não foi configurada. O que existe são o heartbeat e a linha `run stuck`.
- O ensaio do disparo real de `agora-memory-coverage-late` exige 24 h de atraso.
