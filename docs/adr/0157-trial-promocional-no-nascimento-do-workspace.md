# ADR-0157: O workspace criado pela web nasce no Trial, com a concessão promocional na mesma transação, uma vez por workspace

Status: proposta
Data: 2026-11-24
Origem: #1352, fatia 11 do épico #1317 (discovery `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing.md`, §6.3). Emenda o [ADR-0149](0149-catalogo-de-planos-e-estado-do-plano-do-workspace.md) (a chave da concessão do Trial) e usa as transições do [ADR-0152](0152-transicoes-do-plano-portal-troca-de-plano-e-inadimplencia.md) e a admissão do [ADR-0151](0151-debito-admissao-e-parada-por-falta-de-creditos.md).

## Contexto

O workspace novo nascia no plano interno, sem limite e sem créditos; só o operador o levava ao Trial (`ops:plan set … trial`). O fundador decidiu que todo workspace novo ganha o Trial do catálogo (2.000 créditos promocionais, 30 dias, os limites do Trial) e que, no fim dele, os Runs novos param e o Owner vê o caminho para assinar. Os workspaces que já existem não mudam.

## Decisão

- **Nasce no Trial quem nasce pela web.** `createWorkspaceWithOnboarding`, a criação pela web (ADR-0121), chama `startTrialIn` na transação que cria o workspace: a linha de `workspace_plan` (`trial`, estado `trial`, ciclo de 30 dias), a linha do histórico com `changed_by = system` e a concessão promocional pelo razão (`grantCreditsIn`, ADR-0146), com validade no fim do ciclo. O workspace nunca existe sem elas. Os workspaces de amostra e de demo do operador (`createWorkspaceWithDefaultRoom`) e os que já existem ficam no interno; não há backfill.
- **Fato `trial_started`.** A decisão passa por `nextPlanState` (ADR-0152), como toda mudança de plano: com o workspace sem plano, leva ao Trial com a concessão do ciclo; com plano, não muda nada.
- **Uma concessão do Trial por workspace.** A chave da concessão do Trial deixa de ser a do ciclo (`plan_cycle:trial:<início>`, ADR-0149) e passa a ser `trial_promotional`, uma por workspace. O operador ainda pode pôr um workspace no Trial de novo (o plano e o ciclo mudam), mas a concessão já feita é reconhecida pela chave e nada é concedido. Uma concessão do Trial feita antes deste ADR, com a chave do ciclo (`plan_cycle:trial:…`), também é reconhecida (`hasTrialGrant`): o workspace não ganha a nova. Os outros planos continuam com a chave do ciclo.
- **Fim do trial.** Por prazo: a concessão vence no fim do ciclo; a admissão (ADR-0151) expira o vencido antes de reservar, e a varredura de expiração do `run-worker` zera o saldo. Por saldo: a admissão recusa o Run novo quando o saldo não cobre a reserva. Nos dois casos o Run novo para com `limit_reached` (`credit_limit`), com `BILLING_ENFORCEMENT=on`; desligado, tudo segue em sombra, como o resto da cobrança. O estado do plano continua `trial`: o fim não é uma transição, é a falta de créditos.
- **Caminho para assinar.** `GET /billing` ganha `credits.coversNewRun` (aditivo em `BillingOverviewResponse`): se o saldo cobre a reserva de um Run novo, pela regra da admissão, descontado o que venceu e a varredura ainda não expirou; sempre verdadeiro em sombra. Manage → Billing diz ao Owner quando o Trial termina e, quando os créditos não cobrem mais um Run novo (por saldo, mesmo positivo abaixo da reserva, ou por prazo), avisa que os agents não começam Runs novos e oferece os planos pelo checkout (ADR-0150).
- **Observabilidade.** Nenhum sinal novo: a criação conta a transição no `agora.billing.plan.transition.count` (fonte `system`, estado `trial`) e a concessão no `agora.credit.entry.count`, e escreve `workspace plan changed` como a troca do operador.

## Alternativas rejeitadas

- **Conceder depois do commit da criação, como o `setWorkspacePlan`:** uma falha entre as duas transações deixaria um workspace no Trial sem créditos e sem ninguém para repetir o comando. A transação da criação ainda não disputa o saldo com ninguém, então travá-lo nela não custa nada.
- **Chave por ciclo também no Trial:** o operador, ou um caminho futuro, poderia dar ao mesmo workspace um segundo Trial com créditos; o critério do fundador é uma concessão por workspace.
- **Trial também nos workspaces de amostra e de demo:** são do operador, para mostrar o produto, e não devem parar por falta de créditos.
- **Estado novo `trial_ended`:** exigiria uma varredura para mudá-lo e não mudaria nenhuma decisão; a admissão já decide pelo saldo.

## Consequências

- Quem cria o workspace pela web passa a viver com as regras do Trial assim que o operador ligar `BILLING_ENFORCEMENT`, inclusive os limites de armazenamento e de modelos quando forem aplicados (outras fatias).
- Um mesmo e-mail que crie outro workspace ganha outro Trial: a concessão é por workspace, não por pessoa.
- O contrato de `BillingOverviewResponse` é estrito: uma aba aberta antes do deploy recusa a resposta com o campo novo até recarregar (aceito antes do lançamento, #1249).
- Reabre esta decisão: Trial por pessoa ou por domínio, Trial com cartão, ou extensão do Trial pelo operador.

## Como é conferido

`packages/domain/src/modules/onboarding/trial.int.test.ts` (dois workspaces, concessão única mesmo com o operador, amostra no interno, fim por saldo e por prazo), `packages/domain/src/modules/billing/plan-transitions.unit.test.ts` (`trial_started` e a chave do Trial), `workspace-plan.int.test.ts` (Trial com a chave antiga), `billing-overview.int.test.ts` (`coversNewRun`), `e2e/billing.spec.ts`, `apps/api/src/routes/workspaces.routes.int.test.ts` (contadores) e `apps/web/src/components/agora/workspace-billing.test.tsx` (avisos do Trial).
