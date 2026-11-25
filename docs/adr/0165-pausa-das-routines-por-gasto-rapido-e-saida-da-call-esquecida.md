# ADR-0165: O workspace que gasta uma parcela do pool em uma hora tem as Routines pausadas até um Owner liberar, e os agents saem da call dentro da Room em que ninguém fala há 10 minutos, tudo atrás de `BILLING_ENFORCEMENT`

Status: proposta
Data: 2026-11-24
Origem: #1370, parte 3 da fatia de avisos e proteção do épico #1317 (discovery `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing.md`, §5.4, itens 3 e 4). Usa a chave e o plano próprio do [ADR-0151](0151-debito-admissao-e-parada-por-falta-de-creditos.md), o pool do ciclo do [ADR-0160](0160-avisos-de-creditos-em-50-80-e-100-por-cento-do-pool.md) e o relato de minutos da call do [ADR-0155](0155-minutos-da-call-por-janela-e-saida-por-falta-de-credito.md).

## Contexto

O [ADR-0164](0164-runs-simultaneos-por-workspace-e-orcamento-por-agent.md) limita quantos Runs trabalham ao mesmo tempo e quanto cada agent gasta, mas uma Routine em loop (um webhook aceita 30 chamadas por minuto) ainda queima o pool em poucas horas sem ninguém perceber, e uma call interna esquecida aberta segue cobrando a sessão de voz do agent. O alerta diário de log (`RUN_DAILY_COST_ALERT_USD`) só registra, em dólares e por dia. A issue pede um detector por workspace e em créditos, que pause só as Routines, avise os Owners e seja liberado com um clique, e a saída do agent da call em silêncio por 10 minutos.

## Decisão

- **Chave.** As duas proteções valem só com `BILLING_ENFORCEMENT=on` e plano próprio (o mesmo teste do ADR-0151). O plano `internal`, e a chave em `off`, não mudam nada; uma pausa aberta quando a chave desliga não segura nada.
- **Detector de velocidade.** A varredura de minuto em minuto do run-worker (`pauseFastSpenders`) lê os workspaces cujo saldo mudou na última hora (a mesma leitura do ADR-0160) e, no escopo de cada um, o gasto: os débitos aplicados menos os estornos (`usage_debit`, por `created_at`) desde o início da hora, ou desde a última liberação, se for mais recente. O workspace é pausado quando gasto × 100 ≥ pool do ciclo × `BILLING_VELOCITY_POOL_PERCENT` (20 de partida, de 1 a 100), em inteiros; a decisão é do `policy` (`spendVelocityReached`). Sem pool, nada pausa.
- **Uma vez.** Tabela `spend_pause` no banco da API (o gasto e o pool do momento, quem liberou e quando), com índice único parcial em `workspace_id` onde `released_at` é nulo: só uma pausa aberta por workspace, e só a varredura que a insere avisa, também com varreduras ao mesmo tempo. A leitura da última liberação, a soma e a inserção correm numa transação com um advisory lock por workspace (`spend_pause:<workspace>`), que a liberação também toma: uma varredura que encontra uma liberação em curso espera por ela e não reabre a pausa. Índice novo `usage_debit (workspace_id, created_at)` para a soma da hora (migration 0115, com a tabela, a coluna `call_agent.entered_at` e o tipo novo de evento).
- **Só as Routines.** Com uma pausa aberta, o disparo automático de uma Routine (agendado e por webhook) é gravado `refused` com `spend_paused`, nada é postado e ele não conta como falha para a pausa da Routine, como `out_of_credits`. "Run now" é uma pessoa pedindo e segue, como menções, calls e o Metis.
- **Aviso.** E-mail pela porta `Mailer`, tipo novo `spend_pause`, aos Owners (`canManageBilling`): quanto foi gasto na hora, de qual pool, e que as Routines voltam quando um Owner liberar em Manage → Billing.
- **Liberação.** `GET /billing/spend-pause` (o Owner e, desde a #1378, o Manager, `canSeeBilling`) e `POST /billing/spend-pause/release` (só o Owner, `canManageBilling`, 204 também sem pausa aberta); os outros recebem 404. Manage → Billing mostra a faixa "Routines are paused…" com "Resume Routines". O gasto antes da liberação não pausa de novo; gasto novo que alcança a parcela depois dela pausa e avisa outra vez.
- **Call esquecida.** No relato de minutos do bridge (que chega a cada minuto, vazio inclusive, ADR-0155) e no `join` dele, a API decide, antes da falta de crédito, se os agents da call saem: numa call dentro da Room (`livekit`), quando há um agent dentro (`in_call`) e ninguém foi ouvido por `BILLING_CALL_IDLE_MINUTES` (10 de partida, de 1 a 180, na API), contados do fim do último minuto com tempo de `call_transcription` ou `call_voice`, ou da entrada efetiva do agent mais recente se for depois. A entrada é a coluna nova `call_agent.entered_at`, gravada quando o servidor de mídia diz que o agent entrou: um agent ainda `joining` (o bridge atrasado para conectar) nunca é tirado. A decisão é do `policy` (`agentsAreIdleInCall`). A Room recebe, uma vez e sob a trava dela, o evento de sistema `call.agents_idle` (`idleMinutes`), "No one spoke for 10 minutes: agents left this call"; o evento é a marca, sem coluna nova: a partir dele, a resposta é `leave` e o `join` não traz agents. Sem agent, o bridge não fala nem escuta, e os minutos param. As pessoas seguem na call pelo LiveKit. Reunião externa fica de fora: ela já sai quando só restam bots (ADR-0144).
- **Contrato aditivo.** O evento `call.agents_idle`, `SpendPauseResponse` e as duas rotas.
- **Observabilidade.** As linhas `routines paused` e `routines resumed` (motivo `spend_velocity`, ids e milicréditos) e `call agents left` (motivo `idle`), e o `routine fired` com `spend_paused`: só ids, motivos e números (ADR-0014).

## Alternativas rejeitadas

- **Conferir a velocidade a cada débito:** uma leitura do pool a mais por chamada ao modelo e a porta de e-mail em toda a cadeia de débito; o ADR-0160 já recusou isso pelo mesmo motivo, e um minuto de atraso não muda o que a pausa protege.
- **Pausar todos os Runs novos:** pararia as pessoas trabalhando por causa de um loop; o discovery e a issue pedem só as Routines, que é onde o loop mora.
- **Janela de uma hora presa ao relógio (das 9h às 10h):** um gasto que cruza a virada escaparia; a janela é móvel.
- **Marca da call esquecida numa coluna de `call`:** pediria migration e a limpeza; o evento da Room já é único por id e diz o motivo a quem lê.
- **Encerrar a call esquecida:** fecharia a call no LiveKit e tiraria as pessoas; só o que custa sai.

## Consequências e riscos

- Uma Routine pausada por gasto não dispara de novo sozinha depois da liberação o disparo que perdeu: o próximo do schedule segue.
- Os agents que saem de uma call esquecida não voltam nela; quem quiser agents começa outra call.
- A fala de uma pessoa só é medida enquanto um agent escuta; numa call em que a escuta parou por outro motivo, o silêncio é o que a API vê.
- A varredura lê, por workspace ativo, os débitos da última hora a cada minuto, pelo índice novo.
- Reabre esta decisão: parcela por plano no catálogo, janela diferente de uma hora, pausa por agent ou por Routine, ou a volta dos agents à call quando alguém fala.

## Como é conferido

`packages/domain/src/modules/billing/spend-velocity.int.test.ts` (relógio controlado: dispara uma vez e avisa só os Owners, gasto fora da hora, liberação e nova pausa, papéis e dois workspaces, três varreduras ao mesmo tempo, varredura que encontra uma liberação em curso, chave desligada e plano interno), `packages/domain/src/modules/routines/routines.int.test.ts` (agendado e webhook recusados, "Run now" segue, sem falha, liberação), `packages/domain/src/modules/calls/call-usage.int.test.ts` (saída depois de 10 minutos em silêncio, evento uma vez, `join` sem agents, outro workspace, agent ainda entrando e silêncio contado da entrada, chave desligada e plano interno), `packages/domain/src/modules/policy/can-fire-routine.unit.test.ts`, `apps/api/src/routes/billing.routes.int.test.ts`, `apps/api/src/config.unit.test.ts`, `apps/run-worker/src/config.unit.test.ts`, `apps/web/src/components/agora/workspace-billing.test.tsx`, `apps/web/src/components/agora/call-card.test.tsx` e `packages/domain/src/platform/db/migrate.int.test.ts`.
