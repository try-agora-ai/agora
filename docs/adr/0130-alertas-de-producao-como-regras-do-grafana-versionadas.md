# ADR-0130: Os alertas de produção são regras do Grafana versionadas no repositório, e cada processo Node exporta um heartbeat

Status: proposta
Data: 2026-11-17
Origem: #1078. Complementa o ADR-0014 (o que a telemetria leva), o ADR-0033 (OTLP direto ao Grafana Cloud) e o ADR-0038 (métricas dos runs e alerta de custo por log).

## Contexto

O `model_refused` do staging ficou dias sem aviso: só o QA manual o encontrou. Traces, logs e métricas já chegam ao Grafana Cloud, mas não havia nenhuma regra de alerta. O ADR-0038 rejeitou um alerta só no Grafana sobre a métrica de custo porque a regra ficaria fora do repositório e sem teste. Um processo parado também não deixava sinal: os contadores só aparecem depois do primeiro evento, e um processo ocioso parecia igual a um parado.

## Decisão

- **As regras moram em `infra/grafana/alert-rules.json`**, uma por sinal, com janela, limite, pendência e o comportamento sem dados. Não usam template: título, rótulos e anotações são texto fixo, de modo que nenhum alerta leva valor de rótulo nem de linha de log (ADR-0014).
- **`scripts/grafana-alerts.mjs` gera os grupos de um ambiente** no formato da API de provisionamento do Grafana. Eles são aplicados com `gcx api`, com `X-Disable-Provenance`. O ambiente vem de `target_info` nas métricas e do rótulo do Loki nos logs. Os mesmos arquivos servem à produção e ao ensaio no staging.
- **Regras do Grafana (Grafana-managed), e não do ruler do Mimir ou do Loki:** um só lugar para regras de métricas, de logs e do Synthetic Monitoring, com a mesma política de notificação.
- **Heartbeat.** `startTelemetry` registra o gauge observável `agora.process.up`, com valor 1 e sem atributos, lido a cada exportação. As regras de processo parado leem a ausência dele. No Core, o gauge do sweep do índice faz o mesmo papel, sem mudar o Rust.
- **O ambiente isolado de ponta a ponta.** Os grupos levam o ambiente no nome, porque o `PUT` substitui o grupo inteiro. Cada processo Node ganha um `service.instance.id` aleatório, que vira o `instance` da série; sem ele, o cruzamento com `target_info` misturaria staging e produção. No Core e na Credentials, o id vem da variável.
- **Contadores de falha a partir de zero.** O Run Worker põe em 0, na partida, a contagem de cada motivo de falha e a exporta antes de pegar o primeiro Run, esperando por até 5 s. Um contador cumulativo exportado pela primeira vez já com 3 não mostra aumento. Se o coletor não responder nesse prazo, o worker parte assim mesmo, e as primeiras falhas podem não alertar.
- **O contato fica fora do repositório.** O e-mail do fundador, o contact point e a política são configurados no Grafana, como descreve `docs/alerts.md`.
- `scripts/grafana-alerts.test.mjs` confere:
  - a filtragem por ambiente;
  - a ausência de templates;
  - que o alerta de Runs com falha chega em até 15 min;
  - que cada regra está em `docs/alerts.md`, com o seu limite.

## Alternativas rejeitadas

- **Regras só na interface do Grafana:** sem revisão nem histórico, e o limite de cada uma não fica escrito. Foi isso que deixou o ADR-0038 sem alerta.
- **Terraform do provider do Grafana:** mais uma ferramenta e mais um estado para guardar, para uma dúzia de regras.
- **Integração do Temporal Cloud com o Grafana para ver a fila:** é o sinal mais direto do "worker não consome", mas exige configurar a integração e outro token. O heartbeat e a linha `run stuck` cobrem o caso mínimo.
- **Heartbeat no Core e na Credentials:** exigiria mexer em `rust/`. O Core já exporta um gauge periódico; a Credentials fica como lacuna.

## Consequências

- Um nome de métrica ou de rótulo que mude na telemetria quebra a regra em silêncio. O roteiro de aplicação pede a conferência no Explore, e a renomeação precisa atualizar `alert-rules.json`.
- Toda mudança de regra é um pull request mais a reaplicação com o mesmo comando. Uma edição feita na interface é sobrescrita na reaplicação seguinte.
- O staging desligado alertaria pela ausência dos heartbeats, por isso os grupos de staging existem só durante o ensaio.

## Como é conferido

`packages/telemetry/src/process-metrics.unit.test.ts` (o heartbeat em cada coleta), `telemetry-resource.unit.test.ts` (o id por processo), `run-metrics-prime.unit.test.ts` (as falhas a partir de zero) e `scripts/grafana-alerts.test.mjs`. O disparo real de cada alerta é o ensaio no staging descrito em `docs/alerts.md`.

## Quando rever

Quando houver plantão com mais de uma pessoa, quando a integração do Temporal Cloud for ligada, ou quando os alertas passarem de algumas dezenas e o JSON deixar de ser legível.

## Em linguagem simples

Agora existem alertas que mandam um e-mail ao fundador quando os pedidos aos agents falham em massa, quando o site ou a API caem ou dão erro, quando um serviço que processa a fila para, quando a memória das Rooms deixa de ser mantida e quando o serviço de documentos ou de credenciais sai do ar. As regras ficam escritas no repositório, com o limite de cada uma, e nenhum alerta leva o que as pessoas escreveram.
