# ADR-0150: O provedor de pagamento fica atrás da porta PaymentProvider; a Stripe entra por fetch, e a fatura paga ativa o plano e concede o ciclo pelo razão, uma vez por ciclo

Status: proposta
Data: 2026-11-24
Origem: #1333, fatia 12a do épico #1317 (cobrança por créditos). Discovery em `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing-mercado.md`, §B.3 e fatia 8a. Usa o razão (ADR-0146) e o catálogo e o estado do plano (ADR-0149). Emendado pelo [ADR-0152](0152-transicoes-do-plano-portal-troca-de-plano-e-inadimplencia.md) (#1335): portal, troca de plano, renovação, pagamento que falha, carência e cancelamento; a fatura paga passa por `applyPlanFact`, que substitui `applyPaidInvoice`. Emendado pelo [ADR-0161](0161-recarga-por-pacote-e-recarga-automatica-pela-stripe.md) (#1353): pacotes de recarga pelo checkout e recarga automática no cartão salvo.

## Contexto

O fundador decidiu que o saldo de créditos fica no nosso razão e que a Stripe só cobra (assinatura, checkout, pacotes, portal, impostos), com o provedor atrás de uma porta nossa para que um Enterprise possa ir ao Metronome depois. O ADR-0146 deixou a porta `PaymentProvider` para esta fatia. Não havia integração de pagamento: o plano de um workspace só mudava pelo operador (`ops:plan`).

## Decisão

- **Porta `PaymentProvider`** (`packages/domain/src/ports/payment-provider.ts`), sem tipo da Stripe: `createCustomer`, `startCheckout`, `readWebhook` (verifica e traduz) e `findInvoice`. A implementação é `adapters/stripe/`; os testes usam `FakePaymentProvider`. Nada no domínio fora do adaptador conhece a Stripe.
- **Sem SDK.** O adaptador fala com a API REST da Stripe por `fetch` (corpo `application/x-www-form-urlencoded`) e verifica a assinatura com `node:crypto`, como o Resend (#134). São quatro chamadas e uma verificação; o SDK traria outra dependência, com a versão da API dele, sem ganho atrás da porta. A versão da API vai fixa em todo pedido (`Stripe-Version: 2025-03-31.basil`): a forma da fatura muda entre versões, e a versão padrão da conta não pode mudar o que lemos.
- **Um cliente por workspace**, criado na primeira vez que o Owner abre um checkout, só com o id público do workspace (nenhum nome nem email de pessoa). O vínculo fica em `billing_customer` no banco da API, único por workspace e por cliente. Dois primeiros checkouts ao mesmo tempo mandam a mesma chave de idempotência à Stripe, recebem o mesmo cliente e gravam um vínculo.
- **Checkout hospedado.** `POST /billing/checkout` (sessão; só o Owner, por `canManageBilling`; os outros recebem 404) abre uma assinatura mensal do preço do plano na página da Stripe e devolve o endereço. Só Starter, Growth e Scale são vendidos assim. Nenhum dado de cartão passa pelo Ágora. A volta do navegador (`GET /billing/checkout/return`) só redireciona para a web: quem ativa o plano é o webhook, nunca o navegador.
- **Preços por configuração.** Os ids dos preços ficam em `STRIPE_PRICE_STARTER|GROWTH|SCALE`, nunca no código; o valor de cada um sai do catálogo (ADR-0149). `bun run ops:payments prices` acha cada preço pela `lookup_key` (`agora_test_<plano>_monthly`) e cria o que falta, com o produto "Agora (test) <Plano>"; um preço que existe com outro valor é relatado e não mudado (preço na Stripe é imutável). O comando só aceita chave de teste.
- **Webhook** `POST /internal/payments/webhooks`, sem sessão: a assinatura (`Stripe-Signature`, HMAC-SHA256 de `t.corpo`, comparação em tempo constante, até 5 minutos de idade) é conferida no corpo exato antes de qualquer leitura; inválida é 400 sem efeito. O nginx da web deixa passar só esse caminho e o do LiveKit em `/api/internal/` (#1272).
- **A fatura é relida.** `checkout.session.completed` e `invoice.paid` só nomeiam a fatura; o domínio a lê de novo pelo `findInvoice` e age sobre o que ela é agora. Fatura não paga, de preço que não é de plano nosso, de cliente que não é nosso, ou evento de outro tipo, não muda nada e vira a linha de log `payment event not applied`, com o resultado e ids da Stripe.
- **Fatura paga, uma vez.** `applyPaidInvoice` põe o workspace do cliente no plano da fatura, com o período da linha da assinatura como ciclo e estado `active`, sob a trava da linha do plano (como o `setWorkspacePlan`), e grava a mudança com `changed_by = provider:stripe`. Uma fatura cujo período começa no início do ciclo atual ou antes (repetida, ou antiga chegando tarde) não mexe no plano. A concessão do ciclo passa pelo razão com a mesma chave do ciclo do operador (`plan_cycle:<plano>:<início do período>`, ADR-0149), o id da fatura como `source` e validade no fim do período: o mesmo evento repetido, os dois eventos da mesma fatura, mesmo ao mesmo tempo, e o `ops:plan set` do mesmo plano dentro desse ciclo concedem uma vez. Um período que já acabou não concede.
- **Respostas.** Evento verificado é 200, qualquer que seja o resultado, para a Stripe não repetir o que não muda nada; uma falha (Stripe fora ao reler a fatura, banco fora) é 500, que ela repete, e a chave do ciclo segura a repetição.
- **Configuração.** `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` e os três preços: todos ou nenhum. A chave só pode ser de teste (`sk_test_…` ou `rk_test_…`), na API e no comando: a configuração recusa a chave live de propósito nesta fatia. Liberar o modo live é decisão do fundador, junto com a conta definitiva da Stripe do Ágora (hoje a CLI desta máquina está numa conta de outro projeto), e vem num ADR que emenda este. Sem eles as rotas respondem 404. As chaves ficam só em variável de ambiente; nesta fatia nenhuma é ligada no Railway.
- **Observabilidade.** O contador `agora.payment.webhook.count`, por `agora.payment.event.kind` (`checkout_completed`, `invoice_paid`, `ignored`, ou `unknown` na assinatura recusada) e `agora.payment.webhook.result`, sem workspace, cliente nem valor; a concessão conta no `agora.credit.entry.count`. A linha `paid invoice applied` leva o workspace, a fatura, o plano e o valor concedido (ADR-0014).

## Alternativas rejeitadas

- **SDK oficial da Stripe:** dependência grande para quatro chamadas, com tipos e versão da API do pacote; a troca de versão viraria atualização de dependência em vez de uma linha revisada.
- **Confiar no corpo do evento:** a forma muda com a versão da API configurada no endpoint, e um evento atrasado traria o estado de antes. Reler a fatura custa uma chamada por evento e responde o estado atual.
- **Idempotência pelo id do evento:** a mesma fatura chega por dois eventos (`checkout.session.completed` e `invoice.paid`).
- **Chave pelo id da fatura:** concedia uma vez por fatura, mas o `ops:plan set` do mesmo plano no ciclo que a fatura abriu concedia o ciclo de novo, com a chave do operador (achado da revisão da #1333). A chave do ciclo vale para os dois caminhos.
- **Ativar o plano na volta do navegador:** quem volta pode não ter pago, e a volta pode nunca acontecer.
- **Cliente criado com o email do Owner:** levaria dado pessoal à Stripe sem necessidade nesta fatia; o portal e as faturas por email vêm depois, com decisão própria.

## Consequências

- Um workspace pode ter o plano trocado pelo operador e pela Stripe; o histórico diz quem. Uma fatura com período anterior a uma troca do operador não volta o plano, mas concede os créditos do período dela.
- Cada evento de pagamento faz uma chamada à Stripe para reler a fatura.
- O cliente criado na Stripe fica lá mesmo se o checkout for abandonado.
- Portal do cliente, troca de plano com rateio, inadimplência (`past_due`), cancelamento, pacotes, recarga automática e impostos são as fatias seguintes; o modo live e o staging pedem decisão do fundador.
- Reabre esta decisão: outro provedor (Metronome num Enterprise), a Stripe mudar a forma da assinatura do webhook, ou o volume de eventos pedir fila.

## Como é conferido

`packages/domain/src/modules/billing/payments.int.test.ts` (checkout do Owner, cliente uma vez e sob corrida, só o Owner, fatura paga concede uma vez sob corrida e repetição, fatura antiga fora de ordem, ciclo seguinte, dois workspaces, o que não é fatura paga), `packages/domain/src/adapters/stripe/stripe-payments.adapter.int.test.ts` (pedidos à Stripe, assinatura certa, errada e velha, leitura da fatura, preços), `apps/api/src/routes/billing.routes.int.test.ts`, `apps/api/src/payments-command.int.test.ts`, `apps/api/src/config.unit.test.ts`, `apps/api/src/http/origin-check.int.test.ts`, `scripts/web-internal-routes.test.mjs`, `packages/telemetry/src/payment-metrics.unit.test.ts` e `packages/domain/src/platform/db/migrate.int.test.ts`.
