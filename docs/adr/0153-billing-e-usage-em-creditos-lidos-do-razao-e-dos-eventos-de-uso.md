# ADR-0153: Manage → Billing e Usage em créditos leem o razão e os eventos de uso na hora, sem agregado diário, e o dinheiro só aparece para o Owner

Status: proposta
Data: 2026-11-24
Origem: #1340, fatia 9 do épico #1317 (discovery `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing.md`, §4.3; `…-billing-mercado.md`, §C.3). Emenda o [ADR-0107](0107-workspace-manager-role.md) (o Manager vê Usage, agora em créditos) e usa o [ADR-0146](0146-razao-de-creditos-no-banco-da-api.md), o [ADR-0148](0148-evento-de-uso-por-chamada-ao-modelo-do-run.md), o [ADR-0149](0149-catalogo-de-planos-e-estado-do-plano-do-workspace.md), o [ADR-0151](0151-debito-admissao-e-parada-por-falta-de-creditos.md) e o [ADR-0152](0152-transicoes-do-plano-portal-troca-de-plano-e-inadimplencia.md).

## Contexto

O razão, o plano, os eventos de uso e os débitos já estavam no banco da API, mas nenhuma tela os mostrava: Manage → Usage somava o custo dos Runs em dólar, para o Owner e para o Manager, e a linha "out of credits" da Room não levava a lugar nenhum. A issue pede uma tela de cobrança do Owner, Usage em créditos, o perfil de uso por modelo e que quem não administra nunca veja dinheiro. Ela também pede um agregado diário, ou a justificativa de por que ainda não precisa.

## Decisão

- **`GET /billing`, só do Owner** (`canSeeBilling`; os outros recebem 404): plano e estado, ciclo, `past_due_since`, saldo disponível e reservado da projeção (`credit_balance`), as concessões ainda não vencidas com o resto de cada uma (a soma das linhas do razão, ADR-0146), quanto delas foi usado (concedido menos o resto), o último retrato de armazenamento contra os limites do catálogo (ADR-0147, ADR-0149) e, com provedor de pagamento, os planos vendidos e se o workspace já tem cliente. Sem provedor, `payments` vem nulo e a tela diz para falar com a equipe do Agora. A rota responde mesmo sem Stripe.
- **`GET /usage/credits`, do Owner e do Manager** (`canSeeUsage`, ADR-0107): por dia no fuso de quem pede, pelos cinco agents e pessoas que mais usaram e por origem (`usage_event.source`). O crédito de um uso é o débito dele em `usage_debit` menos o estorno, inclusive o débito-sombra (`applied = false`): a tela mostra o que o uso custa, ligada ou não a `BILLING_ENFORCEMENT`, e com a chave ligada a soma bate com o que o razão debitou. Um evento sem débito (anterior à #1332) conta zero. As origens novas (#1338, #1339) entram sem mudança de código.
- **Dinheiro só para o Owner.** O custo em dólar e o perfil por modelo (Runs, chamadas e médias de tokens de entrada, cache, saída e raciocínio no período, a medição do "Run típico" que antes só existia no `ops:usage`) vêm em `GET /usage/credits` só para quem passa em `canSeeBilling`. O `GET /usage` em dólar (#949) passa a ser só do Owner; o Manager recebe 404 nele. A web deixa de chamá-lo.
- **Sem agregado diário por enquanto.** A soma lê `usage_event` pelo índice `(workspace_id, occurred_at)` e acha o débito e o estorno pelo índice único de `usage_debit`. Medido no Postgres local, num workspace com 300 mil chamadas no mês (10 mil por dia), ao lado de outro milhão de eventos de cem workspaces: 219 ms a soma por dia e 103 ms a dos cinco agents; um workspace de 2.700 chamadas no mês, 30 ms. A tela faz cinco somas em paralelo, uma vez ao abrir. Reabre esta decisão: um workspace passar de um milhão de chamadas no mês, ou a leitura de Usage passar de 500 ms no p95; aí entra uma projeção diária por workspace, agent, pessoa e origem, gravada junto do débito.
- **A volta do checkout e do portal vai para `/manage/billing`** (antes, `/manage/usage`), com `?checkout=success|canceled`; a tela diz que o plano muda quando o provedor confirmar o pagamento, porque quem ativa é o webhook (ADR-0150).
- **A tela carrega sob demanda**, num chunk próprio (`workspace-billing`), fora do Work, como Models (#1286). A linha de Run sem crédito ganha "Go to Billing" para o Owner; o que a tela oferece é só oferta, quem decide é a API.

## Alternativas rejeitadas

- **Créditos calculados do custo do evento (custo × multiplicador) em vez do débito:** duplicaria a regra de arredondamento do ADR-0151 e divergiria do razão quando o débito decide zero (assinatura, uso desconhecido, estorno).
- **Mostrar ao Manager o dólar, como antes:** contraria a decisão da issue ("quem não administra vê porcentagem, nunca dinheiro"); o Manager vê créditos e a parte de cada agent, pessoa e origem em porcentagem.
- **Agregado diário já nesta fatia:** uma tabela e uma escrita a mais no caminho de cada chamada do Run, para uma leitura que hoje cabe no índice.
- **Rota própria para o perfil por modelo:** a tela já lê o período de Usage; o perfil vai na mesma resposta, só para o Owner.

## Consequências

- Uma leitura de Usage custa cinco consultas agregadas por abertura da tela; com o volume que reabre a decisão, a projeção diária vira necessária.
- O `GET /usage` em dólar fica sem uso na web; retirá-lo é outra issue.
- A estimativa "≈ N credits per typical request" no editor do agent não entrou nesta fatia: pede o preço do modelo e o multiplicador na API (hoje só no run-worker), atrás da porta do catálogo de modelos.

## Como é conferido

`packages/domain/src/modules/billing/billing-overview.int.test.ts` (plano interno, ciclo e concessões em vigor, usado, provedor de pagamento, só o Owner, dois workspaces), `packages/domain/src/modules/runs/credit-usage.int.test.ts` (somas iguais ao razão, fuso do dia, estorno, Manager sem dinheiro, membro recusado, agent oculto ao Manager, outro workspace), `packages/domain/src/modules/identity/manager.int.test.ts`, `apps/api/src/routes/billing.routes.int.test.ts`, `apps/api/src/routes/usage.routes.int.test.ts`, `apps/api/src/routes/manager.routes.int.test.ts`, `apps/web/src/components/agora/workspace-billing.test.tsx` (cada estado), `apps/web/src/screens/Manage.usage.test.tsx`, `apps/web/src/screens/Manage.billing.test.tsx`, `apps/web/src/components/agora/room-run-attention.test.tsx` e a jornada `e2e/billing.spec.ts`.
