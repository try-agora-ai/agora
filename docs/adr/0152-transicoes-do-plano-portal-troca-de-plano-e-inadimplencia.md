# ADR-0152: As transições do plano ficam numa função pura; upgrade vale na hora com o rateio do ciclo, downgrade na renovação, e o pagamento que falha leva a past_due e, depois da carência, a held

Status: proposta
Data: 2026-11-24
Origem: #1335, fatia 12b do épico #1317 (cobrança por créditos). Discovery em `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing-mercado.md`, fatia 8b. Emenda o ADR-0150 (Stripe) e usa o ADR-0149 (estado do plano) e o ADR-0146 (razão).

## Contexto

Depois do ADR-0150, o plano de um workspace só mudava pela fatura paga ou pelo operador, cada um com o seu código. O Owner não tinha onde gerir a assinatura, e trocar de plano, a renovação, o pagamento que falha e o cancelamento não eram tratados. Os estados `past_due`, `held` e `canceled` existiam na tabela (ADR-0149) sem nada que levasse a eles. A Stripe entrega eventos repetidos e fora de ordem, e o mesmo ciclo pode ser concedido pela fatura e pelo `ops:plan set`.

## Decisão

- **Uma função decide toda transição.** `nextPlanState(estado, fato)` em `billing/plan-transitions.ts`, pura, recebe o plano como está e um fato (`operator_set`, `cycle_paid`, `plan_change_paid`, `payment_failed`, `grace_over`, `subscription_ended`) e devolve o novo estado (ou nenhum), a concessão a fazer e se o fato chegou cedo. `applyPlanFact` é o único executor: trava a linha do plano (`FOR UPDATE`, sob a linha do workspace), grava o novo estado e a linha de histórico com o autor, e depois do commit concede pelo razão uma vez, pela chave (ADR-0149). `setWorkspacePlan` e o webhook passam por ele; a função antiga `applyPaidInvoice` sai.
- **Renovação.** `invoice.paid` de período que começa depois do ciclo atual abre o ciclo com o período da fatura e concede com `plan_cycle:<plano>:<início>`, a mesma chave do operador. Fatura repetida ou antiga não move o plano; concede o período dela só enquanto ele dura. Os créditos do ciclo anterior vencem pela regra do razão.
- **Upgrade na hora.** `POST /billing/plan` (só o Owner, por `canManageBilling`; os outros recebem 404) compara o preço do plano pedido com o do plano **da assinatura na Stripe**. Maior: a assinatura troca de preço com `proration_behavior=always_invoice` e `payment_behavior=pending_if_incomplete`, então a troca só vale se o rateio for pago. A fatura do rateio (`billing_reason=subscription_update`) chega como `plan_change`, com o plano da linha cobrada (para), o da linha creditada (de) e o início no momento da troca. Ela põe o workspace no plano novo, **no mesmo ciclo**, só se a troca for mais recente que a última aplicada (`plan_changed_at`, coluna nova): um rateio antigo, repetido ou fora de ordem, não volta o plano. A concessão é a da própria fatura, sem depender do estado: ⌊(créditos de "para" − de "de") × parte do ciclo que faltava na troca⌋, em milicréditos, com chave `plan_upgrade:<id da fatura>` e validade no fim do ciclo. Assim, dois upgrades no mesmo ciclo concedem cada um a sua diferença em qualquer ordem, e o mesmo rateio contado de novo depois de uma concessão que falhou concede o que faltou. Um rateio que não creditou plano nosso não concede.
- **Downgrade na renovação.** Plano menor: a assinatura troca de preço com `proration_behavior=none`; o ciclo pago continua no plano maior, e a fatura da renovação traz o menor, como qualquer renovação.
- **Falha depois do commit.** A mudança do plano e a concessão são duas transações (ADR-0149). Se a concessão falhar, o webhook responde 500, a Stripe repete, e a transição devolve a mesma concessão pela mesma chave, mesmo com o plano já mudado.
- **Rateio que chega antes da renovação.** Um `plan_change` de um ciclo que o workspace ainda não abriu (ou de um workspace sem plano) não é aplicado ao ciclo velho: o webhook responde 409 `payment_event_too_early`, e a Stripe o repete depois que a renovação chegar. Um de um ciclo já passado não muda nada.
- **Pagamento que falha.** `invoice.payment_failed` relê a fatura: paga desde então, ou de rateio, não muda nada; ainda aberta, de assinatura de plano nosso, do ciclo atual ou seguinte, leva `active` a `past_due` e grava `past_due_since` (coluna nova em `workspace_plan`, com `check` que a exige só em `past_due` e `held`). A falha repetida não reinicia a carência.
- **Carência e retenção.** A varredura horária do run-worker (a dos créditos) leva a `held`, com histórico `changed_by = system`, o plano em `past_due` desde há `BILLING_GRACE_DAYS` dias ou mais (7 na partida, configuração do run-worker, de 0 a 90). Pagamento que entra, antes ou depois, abre o ciclo da fatura e devolve a `active`. O operador pôr o mesmo plano no ciclo também devolve ao estado de partida; num ciclo cujo plano mudou por rateio, isso não concede nada (o ciclo já teve a base e o rateio).
- **Cancelamento.** `customer.subscription.deleted` relê a assinatura: terminada (`ended_at`) depois do início do ciclo atual, leva a `canceled`, com o mesmo ciclo; os créditos pagos vencem no fim dele. O fim tardio de uma assinatura anterior ao ciclo atual (o cliente assinou de novo) não muda nada.
- **Portal.** `POST /billing/portal` (só o Owner) abre a sessão do portal da Stripe para o cliente do workspace (cartão, faturas, cancelamento), com volta para `/manage/usage`. Workspace sem cliente, ou sem assinatura viva na troca de plano, recebe 409 `subscription_required`.
- **Bloqueio.** `held` impede um Run novo só com `BILLING_ENFORCEMENT=on`, a chave da admissão por créditos (ADR-0151, #1332); desligado, só registra. As pessoas continuam lendo e escrevendo.
- **Porta.** `PaymentProvider` ganha `openPortal`, `findLiveSubscription`, `findSubscription` e `changeSubscriptionPlan`; `PaymentEvent` ganha `payment_failed` e `subscription_ended`; `PaymentInvoice` ganha `reason` (`cycle` ou `plan_change`). Nada de tipo da Stripe fora do adaptador.
- **Observabilidade.** O contador `agora.billing.plan.transition.count` por `agora.billing.plan.transition.source` (`stripe`, `operator`, `system`) e `agora.billing.plan.status` (o estado de chegada), sem workspace nem valor. A linha `workspace plan changed` leva o workspace, os planos, os estados e a origem; `payment event applied` leva o workspace, o fato, os ids da Stripe e o valor concedido.

## Alternativas rejeitadas

- **Agendamento da Stripe (subscription schedules) para o downgrade:** a troca ficaria registrada como fase futura e o portal mostraria o plano atual até o fim; mas são mais chamadas e mais estado para reler, e a renovação já traz o plano novo.
- **Upgrade sem `pending_if_incomplete`:** a assinatura subiria mesmo com o cartão recusado, e o workspace ficaria no plano maior sem ter pago o rateio.
- **Carência calculada na leitura em vez de gravada:** sem varredura, mas o histórico não diria quando o plano foi retido, e cada decisão teria de saber a carência.
- **Rateio calculado a partir do plano gravado:** dependia da ordem em que as faturas chegam e se perdia num reenvio depois de o plano mudar (achado da revisão da #1335).
- **Guardar o id da assinatura:** resolveria o cancelamento tardio, mas a comparação do fim da assinatura com o início do ciclo responde o mesmo sem outra coluna.
- **Responder 200 ao rateio que chega cedo:** a Stripe não repetiria, e o upgrade daquele ciclo se perderia.

## Consequências

- Entre o pedido de upgrade e a fatura do rateio paga, o workspace continua no plano antigo.
- Um downgrade pedido e, no mesmo ciclo, um upgrade: a Stripe rateia sobre o preço já trocado, e o Owner paga a diferença de novo. Raro; fica para uma fatia com agendamento.
- Uma troca de plano feita pelo portal, se a configuração do portal permitir, segue as mesmas regras pelas faturas.
- Um rateio de ciclo que nunca abre (a renovação nunca paga) é repetido pela Stripe até ela desistir, com a linha `payment event not applied` a cada vez.
- `held` só tem efeito nos Runs; os limites de armazenamento e as telas são de outras fatias.
- Reabre esta decisão: o fundador mudar a regra da carência ou o que `held` bloqueia, agendamento de downgrade, ou outro provedor.

## Como é conferido

`packages/domain/src/modules/billing/plan-transitions.unit.test.ts` (cada transição em tabela), `packages/domain/src/modules/billing/plan-lifecycle.int.test.ts` (renovação, upgrade, downgrade, falha, carência, retenção, recuperação, cancelamento, `ops:plan set` depois do rateio, só o Owner, dois workspaces e eventos repetidos e embaralhados por semente, com um e com dois upgrades no ciclo, que terminam no mesmo estado sem concessão em dobro), `packages/domain/src/adapters/stripe/stripe-payments.adapter.int.test.ts`, `apps/api/src/routes/billing.routes.int.test.ts`, `apps/api/src/http/origin-check.int.test.ts`, `apps/run-worker/src/config.unit.test.ts`, `packages/telemetry/src/plan-metrics.unit.test.ts` e `packages/domain/src/platform/db/migrate.int.test.ts`.
