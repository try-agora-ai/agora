# ADR-0156: Usage soma, na leitura, os Runs anteriores aos eventos de uso como estimativa, sem convertê-los e sem débito

Status: proposta
Data: 2026-11-24
Origem: #1348, épico #1317. Emenda o [ADR-0153](0153-billing-e-usage-em-creditos-lidos-do-razao-e-dos-eventos-de-uso.md) (Usage em créditos lê só os eventos de uso) e usa o [ADR-0145](0145-tabela-de-precos-nossa-e-caminho-de-cobranca-do-run.md), o [ADR-0148](0148-evento-de-uso-por-chamada-ao-modelo-do-run.md) e o [ADR-0151](0151-debito-admissao-e-parada-por-falta-de-creditos.md).

## Contexto

Manage → Usage passou a somar `usage_event` e o débito de cada um (ADR-0153). Os eventos só existem desde a madrugada de 2026-11-24 (#1321); antes disso, o que um Run gastou ficou só na linha do Run (`run.cost_micro_usd`, ADR-0038). No staging, um workspace com dezenas de Runs em novembro via zero créditos no mês, e quem olha conclui que não houve uso. A issue oferece dois caminhos: converter os Runs antigos em eventos de uso, uma vez e marcados como reconstituídos, ou somar os Runs na tela.

## Decisão

- **A leitura de Usage (`getCreditUsage`) soma os Runs do período que chamaram o modelo e não têm nenhum evento de uso.** Um Run entra pela soma dos eventos ou pela dos Runs, nunca pelas duas (`not exists` em `usage_event` pelo índice `(workspace_id, run_id)`). Nada é gravado: nem evento, nem débito, nem lançamento no razão. Ler de novo dá o mesmo número.
- **O crédito de um desses Runs é estimado** como o débito de uma chamada seria (ADR-0151): o custo do Run vezes o multiplicador de texto em vigor (`BILLING_MULTIPLIER_TEXT`, senão `BILLING_MULTIPLIER`, como no Run Worker; a API passa a lê-lo), em centésimos, arredondado para cima uma vez por Run. Um Run pela assinatura conta zero, como as chamadas dele contariam. As chamadas de uso desconhecido já ficam fora do custo do Run (ADR-0037) e, no débito, também contam zero.
- **O Run conta como um uso**, no dia em que foi pedido (no fuso de quem lê), no agent, em quem pediu e numa origem própria, `run_estimated`; para o Owner, o custo em dólar entra no total do período. O perfil por modelo continua só dos eventos: o Run não guarda as médias por chamada.
- **A resposta diz quanto é estimado pela origem, não por um campo novo.** Em `GET /usage/credits`, a parte que veio dos Runs é a origem `run_estimated` em `sources` (créditos e número de Runs). O contrato não muda: `source` já é texto livre, e a resposta é um `z.strictObject`, que uma web de antes ou de depois do deploy recusaria com um campo a mais ou a menos (web e API sobem em separado no staging). A tela chama a origem de "Agent runs, estimated" e escreve que aqueles créditos são estimados a partir do que cada Run gastou, porque rodaram antes de o Ágora gravar cada chamada; a web anterior mostra o nome cru da origem.
- **Agents e pessoas são somados sem corte quando há Runs a juntar**, e o corte dos cinco que mais usaram é feito depois da soma. Sem Runs a juntar, a leitura é a do ADR-0153, com o corte no banco.

## Alternativas rejeitadas

- **Converter os Runs antigos em eventos de uso reconstituídos:** pede uma marca nova em `usage_event` (migration), um comando a rodar em cada ambiente na hora certa e, para a tela mostrar créditos, ou um débito (que a issue proíbe) ou crédito calculado do custo no meio da soma dos débitos, que o ADR-0153 recusou. Um Run em curso na hora da conversão ainda poderia ganhar eventos depois e contar duas vezes.
- **Somar os Runs só nos dias sem eventos:** o dia da virada (2026-11-24) tem Runs dos dois tipos, e eles sumiriam.
- **Um campo `estimated` na resposta:** quebra Manage → Usage nas duas combinações de versões entre web e API durante o deploy, pelo `strictObject` (achado da revisão independente).
- **Mostrar os Runs antigos em dólar:** o Manager não vê dinheiro (ADR-0153).

## Consequências

- A leitura faz quatro somas a mais em `run`, pelo índice do workspace e da criação; os Runs sem evento param de crescer, porque todo Run novo grava eventos (ADR-0148).
- A estimativa usa o multiplicador de hoje, não o da época; o de partida (3) não mudou desde o ADR-0145. Mudar o multiplicador muda a estimativa dos Runs antigos, nunca o que os eventos debitaram.
- Um Run conta como uma chamada na contagem de usos, embora possa ter feito várias; a tela diz isso.
- Quando nenhum período visível tiver Runs sem evento, a soma deixa de ser necessária; retirá-la é outra issue.

## Como é conferido

`packages/domain/src/modules/runs/credit-usage.int.test.ts` (Runs antigos por dia, agent, pessoa e origem; arredondamento; Run pela assinatura e Run sem chamada; Run com eventos contado uma vez; leitura repetida igual; saldo sem débito; outro workspace; multiplicador em vigor), `apps/api/src/routes/usage.routes.int.test.ts`, `apps/api/src/config.unit.test.ts` e `apps/web/src/screens/Manage.usage.test.tsx`.
