# ADR-0160: Os avisos de créditos em 50, 80 e 100% do pool do ciclo saem uma vez por limiar e ciclo, por uma varredura do run-worker que manda e-mail aos Owners e Managers, e a web mostra a faixa do limiar de agora

Status: proposta
Data: 2026-11-24
Origem: #1351, parte 1 (avisos) da fatia de avisos e proteção do épico #1317 (discovery `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing.md`, §5.2). A proteção (teto por agent, Runs simultâneos por workspace, detector de velocidade, saída da call esquecida) ficou numa issue própria. Usa o pool do [ADR-0153](0153-billing-e-usage-em-creditos-lidos-do-razao-e-dos-eventos-de-uso.md), a concessão do Trial do [ADR-0157](0157-trial-promocional-no-nascimento-do-workspace.md) e o débito do [ADR-0151](0151-debito-admissao-e-parada-por-falta-de-creditos.md).

## Contexto

O workspace com plano próprio gasta o pool do ciclo sem saber: o primeiro sinal era o Run recusado por `credit_limit`. A issue pede um aviso por e-mail e uma faixa em 50, 80 e 100% do pool, e que cada aviso saia uma vez por limiar e ciclo. Os débitos acontecem no run-worker, que não tinha porta de e-mail.

## Decisão

- **Pool.** O do ciclo, como a tela de Billing o mostra (ADR-0153): as concessões que o ciclo do plano fez, pela chave, que vencem com ele. Entra a concessão do Trial (`trial_promotional`, ADR-0157), que o filtro deixava de fora: sem ela, o Trial, onde o 100% chega primeiro, nunca avisaria, e a tela mostrava o pool do Trial vazio. Recarga e ajuste do operador ficam fora. Usado = concedido − resto; o limiar é alcançado quando usado × 100 ≥ concedido × limiar, em inteiros.
- **Uma vez por limiar e ciclo.** Tabela `credit_warning` (`workspace_id`, `cycle_started_at`, `threshold` em 50, 80 ou 100, `created_at`) com índice único `(workspace_id, cycle_started_at, threshold)`. Quem alcança um limiar grava todos os limiares até ele com `ON CONFLICT DO NOTHING`; só os gravados agora avisam, e só o maior deles vira e-mail (quem pula de 40% para 85% ouve falar de 80%, e nunca de 50%). Um ciclo novo começa sem linhas e avisa de novo. É a constraint que garante "uma vez", também com duas varreduras ao mesmo tempo.
- **Quando: varredura de minuto em minuto do run-worker** (`sendCreditWarnings`). Lê os workspaces cujo saldo mudou na última hora (`credit_balance.updated_at`, uma linha por workspace) e, para cada um, no próprio escopo, o plano e o pool num snapshot. A janela maior que o período cobre uma varredura que falhou ou um worker reiniciado; o limiar já gravado não avisa de novo. Em sombra, ou no plano interno, nada move o pool, e nada avisa.
- **E-mail pela porta `Mailer`** (Resend, ADR-0032), tipo `credit_warning`, aos Owners e Managers do workspace (quem passa em `canSeeUsage`, os que já veem Usage, ADR-0153): o nome do workspace, a porcentagem, créditos usados de concedidos e o fim do ciclo; em 100%, que os agents não começam pedidos novos sem crédito. Sem conteúdo de Room, sem link (o run-worker não conhece a origem da web): o texto aponta Manage → Billing. O run-worker passa a ler `RESEND_API_KEY` e `RESEND_FROM`; sem a chave, os avisos vão só para o log (`email not sent`), sem endereço nem texto, e o worker sobe mesmo em produção. Um e-mail que falha não é reenviado: o limiar fica gravado, e a faixa continua mostrando.
- **Faixa.** `GET /billing/warning` dá o limiar alcançado agora (`50 | 80 | 100 | null`), lido na hora do pool, a Owners e Managers (uma porcentagem, nunca dinheiro, ADR-0153); os outros recebem 404. A web lê a cada página aberta e mostra a faixa embaixo do cabeçalho, como a de conexão (#121): em 100%, em todo o Work, para Owner e Manager; em 50 e 80%, só em Manage, para o Owner. "Go to Billing" só para o Owner. A linha na Room para quem pediu, em 100%, já existe (`credit_limit`, ADR-0151).
- **Observabilidade.** A linha `credit warning sent` (workspace, limiar, quantos destinatários, quantos e-mails saíram) e o `email sent` por tipo, que já conta os e-mails. Só ids e números (ADR-0014).

## Alternativas rejeitadas

- **Avisar logo depois de cada débito, no caminho do Run:** mais imediato, mas uma leitura do plano e das concessões a mais a cada chamada ao modelo, e a porta de e-mail em todo `Pick<Deps>` da cadeia de débito (Run, call, chamadas fora do Run). Um minuto de atraso não muda nada para quem lê um e-mail.
- **Faixa lida das linhas de `credit_warning`:** a faixa ficaria presa ao que foi avisado; lida do pool na hora, mostra o estado de agora, sem depender da varredura.
- **Mandar o e-mail pela API, com uma fila:** a API não tem varredura; uma fila nova para um e-mail por limiar e ciclo não se paga.
- **Tornar `RESEND_API_KEY` obrigatória no run-worker em produção:** derrubaria o deploy antes de alguém pôr a chave no serviço; o aviso que não sai fica no log e a faixa continua.

## Consequências

- O run-worker precisa das mesmas `RESEND_API_KEY` e `RESEND_FROM` da API para os e-mails saírem; até lá, só a faixa avisa.
- Cada workspace que gastou na última hora é lido uma vez por minuto (três consultas curtas). Com muitos workspaces ativos, a janela ou o período mudam.
- Um e-mail que falhou não volta; o próximo limiar do ciclo volta a avisar.
- Reabre esta decisão: avisos no canal da pessoa (ADR-0070), orçamento por agent (a parte 2), recarga automática ou excedente, que mudam o que é "acabar o pool".

## Como é conferido

`packages/domain/src/modules/billing/credit-warnings.int.test.ts` (cada limiar uma vez, salto de dois limiares, Owners e Managers sem member nem outro workspace, ciclo novo, três varreduras ao mesmo tempo, sombra, plano interno, recarga, janela, Trial, faixa por papel), `billing-overview.int.test.ts` (pool do Trial), `apps/api/src/routes/billing.routes.int.test.ts` (`GET /billing/warning`), `apps/run-worker/src/config.unit.test.ts` (Resend), `apps/web/src/lib/workspace-role.test.ts` (quem vê a faixa), `apps/web/src/screens/Work.credit-warning.test.tsx` e `packages/domain/src/platform/db/migrate.int.test.ts`.
