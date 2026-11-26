# ADR-0164: Os Runs de um workspace que passam do limite de trabalho simultâneo esperam na fila, e o orçamento de cada agent, por dia e por ciclo, recusa ou só registra na admissão, tudo atrás de `BILLING_ENFORCEMENT`

Status: proposta
Data: 2026-11-24
Origem: #1369, parte 2 da fatia de avisos e proteção do épico #1317 (discovery `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing.md`, §4.2 e §5.4). Emenda o [ADR-0151](0151-debito-admissao-e-parada-por-falta-de-creditos.md) (o teto do saldo negativo, que ele deixou para esta fatia, e um motivo novo de recusa na admissão). O detector de velocidade e a saída da call esquecida ficaram na #1370.

Emendada pela #1378 (2026-11-25): o Manager também lê e define os tetos de agent (`canManageAgentCaps`), e vê "Go to Billing".

## Contexto

O ADR-0151 aceita que cada Run trabalhando passe do zero em uma chamada, e que o número de Runs trabalhando ao mesmo tempo num workspace não tem limite: com dez Rooms ativas, o saldo pode ir a −45.000 créditos. A issue pede um limite de Runs simultâneos por workspace, em que os que passam esperam e não falham, e um orçamento por agent (no glossário, "orçamento"; na interface, "usage limit"), mensal e diário, `hard` ou `warn`, definido por quem gere Billing.

## Decisão

- **Chave.** As duas proteções valem só com `BILLING_ENFORCEMENT=on` e plano próprio, como a admissão do ADR-0151. O plano `internal`, e a chave em `off`, não mudam nada.
- **Limite de Runs trabalhando por workspace.** `BILLING_WORKSPACE_MAX_WORKING_RUNS` (5 de partida, de 1 a 100) no run-worker, em `deps.billing.workspaceMaxWorkingRuns`. A passagem `queued → working` (`startRunWorking`, que a activity `markRunWorking` chama) conta, sob a trava da Room e depois dela, os Runs `working` do workspace, segurando um advisory lock transacional por workspace (`pg_advisory_xact_lock`, chave `run_working:<workspace>`): dois Runs que começam ao mesmo tempo contam um depois do outro. A decisão é do `policy` (`canStartWorking`). No limite, nada é gravado, o Run segue `queued`, e a activity responde `{ waiting: true }`.
- **A espera fica no workflow.** O `agent-run` pergunta de novo a cada 3 segundos. Só espera vaga o Run que vai trabalhar, lido sob a trava da Room: um que não está mais `queued` (tirado da fila pelo Stop ou pelo arquivamento da Room) termina `removed_from_queue` na pergunta seguinte; um que não pode mais responder (o agent saiu da Room, ou quem pediu perdeu o acesso) começa logo, para terminar antes de qualquer chamada ao modelo. Cada pergunta relê o plano e a chave: um workspace que sai dos planos que seguram (o interno, a chave em `off`) libera o Run na pergunta seguinte. O plano `held` ou o saldo que acaba enquanto o Run espera não o tiram da fila: ele espera a vaga, que se abre quando um Run trabalhando termina (todo Run tem tempo total limitado). Então trabalha como todo Run já admitido: o saldo que acabou o para antes da chamada em que o disponível mais a reserva dele não bastam (ADR-0151); o plano `held` não o para, porque só impede Runs novos e o Run na fila foi admitido antes (ADR-0152). O marcador `workspace-working-limit-1369` só é escrito quando um Run espera pela primeira vez: o histórico de quem nunca esperou é o de antes, e o replay prova. O Run que espera não começou: o tempo total dele só corre depois de `working`. A mensagem da pessoa já está guardada e o Run não falha, então nada se perde.
- **Ordem das travas.** A do workspace vem sempre depois da da Room, e só este caminho a toma: nenhuma transação que a segura espera por uma Room.
- **Orçamento por agent.** Tabela `agent_credit_cap` no banco da API (uma linha por agent, chave estrangeira composta com o workspace e o agent), com `mode` (`hard` ou `warn`), `daily_credits` e `cycle_credits` em créditos inteiros, cada um opcional, quem mudou e quando. O dia é o dia UTC; o "mensal" é o ciclo do plano (`workspace_plan.cycle_started_at`), o mesmo do pool (ADR-0153), e não o mês do calendário.
- **Gasto do agent.** Os débitos aplicados menos os estornos (`usage_debit`) dos eventos de uso do agent (`usage_event.agent_id`: os Runs dele e os minutos dele em calls) desde o início do dia ou do ciclo. Um débito-sombra não moveu nada e não conta.
- **Na admissão.** No `admitRunIn`, já sob a trava da Room, depois do plano `held` e antes da reserva: alcançar um teto (gasto ≥ teto) recusa o Run em `hard` com o motivo novo `agent_cap`, pelo mesmo caminho do `credit_limit` (o Run vai a `limit_reached` na transação de `queued`, a linha é do sistema, a mensagem fica). Em `warn`, o Run é admitido e a linha de log `agent credit cap reached` registra. A decisão é do `policy` (`agentCapDecision`).
- **Contrato aditivo.** `agent_cap` entra no motivo de `limit_reached` e nas saídas dos Runs do Owner. A linha da Room diz "Atlas can't start: it reached its usage limit", com "Go to Billing" para quem gere Billing. `GET /billing/agent-caps` e `PUT /billing/agent-caps/:agentId`, para o Owner e o Manager (`canSeeBilling`, `canManageAgentCaps`, #1378); o membro, e um agent de outro workspace, recebem 404. Manage → Billing ganha a seção "Agent usage limits" fora do plano interno.
- **Observabilidade.** `run start deferred` (motivo `workspace_working_limit`), `agent credit cap reached` (modo), `run admission refused` (motivo `agent_cap`) e `agent credit cap set`: só ids, modos e números (ADR-0014).

## Alternativas rejeitadas

- **Limite no schedule da Room ou num workflow por workspace:** o schedule só conhece a própria Room; um workflow por workspace por cima dos schedules mudaria o caminho de todo Run e pediria `patched()` em dois workflows. O banco já é quem sabe quantos Runs trabalham.
- **Esperar por novas tentativas da activity (erro repetível):** sem mudar o workflow, mas o atraso de cada tentativa cresce até 100 s e uma activity local com muitas tentativas segura a tarefa do workflow; e "esperar" viraria "falhar e repetir" nos logs.
- **Trava na linha do saldo:** ela é a do débito de cada chamada; misturar as duas faria Runs que começam esperar débitos de outros.
- **Orçamento conferido antes de cada chamada:** mais exato, mas uma leitura a mais a cada chamada, e a porta `AgentRuntime` segue síncrona (ADR-0151).
- **Mês do calendário no lugar do ciclo:** o Owner lê o gasto pelo ciclo em Billing; dois "meses" diferentes confundiriam.

## Consequências e riscos

- O teto do saldo negativo do ADR-0151 passa a ser `BILLING_WORKSPACE_MAX_WORKING_RUNS` × o custo da maior chamada (5 × 1.500 = 7.500 créditos de partida), qualquer que seja o número de Rooms.
- O Run que espera ocupa o seu lugar no schedule da Room; entre Rooms, a ordem de quem passa não é a de chegada.
- Um Run que volta de uma aprovação (`awaiting_approval → working`) não passa pelo limite.
- O orçamento é conferido na admissão: um Run admitido abaixo do teto pode passar dele enquanto trabalha.
- Um workflow cancelado enquanto espera ainda espera a vaga para terminar cancelado.
- Reabre esta decisão: limite por plano no catálogo, fila justa entre Rooms, orçamento por grupo (v2) ou conferido a cada chamada.

## Como é conferido

`packages/domain/src/modules/runs/workspace-working-limit.int.test.ts` (quatro ao mesmo tempo com vaga para dois, a vaga devolvida, o Run tirado da fila pelo Stop e pelo arquivamento, o agent que saiu da Room, o plano que muda, sombra e interno, dois workspaces), `apps/run-worker/src/workflows/workspace-limit.wf.test.ts` (o excedente espera e depois posta; o tirado da fila termina enquanto o outro trabalha), `packages/domain/src/modules/runs/agent-credit-cap.int.test.ts` (`hard` diário e do ciclo, `warn`, outro agent, sombra e interno, papéis e dois workspaces), `packages/domain/src/modules/policy/can-spend-on-run.unit.test.ts`, `apps/api/src/routes/billing.routes.int.test.ts`, `apps/run-worker/src/config.unit.test.ts`, `apps/web/src/components/agora/workspace-billing.test.tsx`, `apps/web/src/components/agora/room-run-attention.test.tsx`, `agent-run.replay.test.ts` e `packages/domain/src/platform/db/migrate.int.test.ts`.
