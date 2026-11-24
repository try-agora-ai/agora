# ADR-0151: Cada evento de uso do Run vira um débito, a admissão reserva créditos sob a trava da Room, e o Run sem crédito para antes da chamada seguinte, tudo atrás de `BILLING_ENFORCEMENT`

Status: proposta
Data: 2026-11-24
Origem: #1332, fatia 6 do épico #1317 (discovery `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing.md`, §3.3, §5.1 e fatia 5 da §9). Emenda o [ADR-0146](0146-razao-de-creditos-no-banco-da-api.md) (saldo nunca negativo; o débito do Run fica para esta fatia) e o [ADR-0036](0036-limites-e-falhas-do-run-sem-post-e-linha-ate-dispensar.md) (um limite novo, `credit_limit`). Usa o [ADR-0148](0148-evento-de-uso-por-chamada-ao-modelo-do-run.md) e o [ADR-0149](0149-catalogo-de-planos-e-estado-do-plano-do-workspace.md).

## Contexto

O uso do Run é medido por chamada (ADR-0148) e o saldo mora num razão (ADR-0146), mas nada era debitado nem recusado. O fundador decidiu que o saldo que acaba no meio de um Run termina a chamada em curso e para sem postar, que o workspace sem plano definido (o interno) nunca é recusado, e que a assinatura é interna no lançamento. Este é o caminho de toda mensagem: um erro aqui para o produto, e o staging tem Runs abertos.

## Decisão

- **Chave.** `BILLING_ENFORCEMENT` (`off` por padrão, `on`), lida pela API e pelo run-worker em `deps.billing`; ausente vale `off`. Com `off`, tudo é medido e debitado em sombra e nada é recusado. Com `on`, num workspace com plano próprio, a admissão, a parada e o estorno valem. O plano `internal` fica sempre em sombra. Ligar no staging é decisão do fundador.
- **Débito por evento de uso.** Cada chamada com uso conhecido custa ⌈custo em µUSD × multiplicador ÷ 10⌉ milicréditos (1 crédito = US$ 0,01; o multiplicador do evento, em centésimos, ADR-0145), arredondado uma vez. Quem grava o evento (a tentativa, ou o leitor do heartbeat de um worker morto) debita logo depois, pela mesma chave do evento: duas escritas debitam uma vez. A tabela nova `usage_debit` (só-acrescenta por trigger) guarda, por evento, o débito e, se houver, o estorno: milicréditos, `applied` (se moveu o razão) e, quando não moveu, o motivo: `enforcement_off`, `internal_plan`, `subscription` (débito zero: a assinatura é interna no lançamento) ou `unknown_usage` (chamada sem uso conhecido, ADR-0037). Isso é o **débito-sombra**: com `off`, a soma dos débitos é a dos eventos.
- **Saldo abaixo de zero, por no máximo uma chamada.** O débito do uso (`debitUsage`) nunca é recusado por saldo: o dinheiro já foi gasto. O que as concessões gastáveis não cobrem sai da última delas na ordem de consumo (ou da última concessão, sem nenhuma gastável), cujo resto fica negativo, e o disponível também. O `check` de `credit_balance.available_millicredits` passa de `>= 0` a `>= -10¹²` (o teto de um movimento). O que segura o limite de uma chamada é a checagem antes de cada chamada, abaixo.
- **Admissão na transação da mensagem.** Depois do evento `queued` do Run, sob a trava da Room (passo `after` do `appendEvent`), o Run reserva `BILLING_RUN_RESERVE_CREDITS` (5 de partida, cerca de uma chamada típica, discovery §3.3) com a chave `run_<id>:reserve`. A trava do saldo vem depois da da Room (ADR-0146); a linha do workspace não é travada de novo, porque a Room travada já prova que ele existe. Sem saldo para a reserva, o Run vai na mesma transação de `queued` a `limit_reached` com `credit_limit`, grava o `run.state_changed` (autor: sistema, não o agent) e não é lançado; a mensagem da pessoa fica. Vale para toda forma de pedir um Run (menção, conversa pessoal, call, Routine, retomada de steer) e para o "Try again". O `run_started_at_check` aceita um Run `credit_limit` que nunca começou.
- **Durante o Run.** No começo de cada tentativa, o Run lê o que pode gastar: o disponível do workspace mais a própria reserva. Cada chamada ouvida desconta seus créditos na hora, e cada débito gravado traz o valor para o do razão, quando outro Run do workspace gastou no meio. Antes de cada chamada ao modelo (e de cada ferramenta e steer, como os limites do ADR-0036), sem crédito, o Run para com `credit_limit`; a chamada em curso termina e nada é postado. Uma resposta cuja última chamada deixou o valor abaixo de zero também não é postada, como a que passa de um limite do Run (ADR-0036). A checagem não espera o banco: a porta `AgentRuntime` segue síncrona.
- **Fim do Run.** O `reportEnd`, que o workflow já chama em todo fim, libera a reserva (uma vez) e, num Run `failed` por `model_unavailable` ou `model_refused`, estorna cada débito do Run, uma vez, no razão e em `usage_debit` (os débitos-sombra são estornados em sombra).
- **Routine.** O disparo agendado de um workspace sem crédito para um Run é pulado: a firing fica `refused` com `out_of_credits`, nada é postado, e ela não conta como falha para a pausa da Routine.
- **Workflow sem `patched()`.** A checagem, o débito e a liberação ficam nas activities; a parada volta pelo `limit_reached` que o workflow já trata, e a liberação pelo `reportEnd` que ele já chama. O histórico de um Run aberto não muda, e o teste de replay existente prova.
- **Contrato aditivo.** `credit_limit` entra no motivo de `limit_reached` (`run.state_changed`, Runs do Owner, linhas da Room). A linha diz "Atlas can't start: this workspace is out of credits", no lugar de "couldn't respond".
- **Observabilidade.** As linhas de log `run admission refused` (motivo `credit_limit`), `usage debit recorded` (aplicado ou o motivo, e os milicréditos) e `usage debits refunded` são a fonte das contagens de recusas por motivo e de débitos; só ids, motivos e valores, nunca conteúdo (ADR-0014). Os lançamentos do razão seguem em `credit entries recorded`.

## Alternativas rejeitadas

- **Débito-sombra no próprio razão:** o workspace interno não tem concessão, e cada lançamento pede uma; o saldo de quem não paga ficaria negativo sem sentido.
- **Recusar o débito sem saldo (como o ADR-0146 fazia):** o uso já foi pago ao provedor; recusar perderia o registro.
- **Esperar o banco antes de cada chamada:** mudaria a porta `AgentRuntime` para assíncrona no adaptador do pi, e somaria latência a cada passo; a contagem local com correção pelo razão erra só quando dois Runs do mesmo workspace gastam ao mesmo tempo.
- **Reservar o teto do Run:** com o teto de US$ 5, a reserva recusaria quase todo workspace pequeno; a reserva pequena com checagem por chamada é a do discovery.
- **Liberar a reserva no workflow:** mudaria o histórico e pediria `patched()`; o `reportEnd` já roda em todo fim.

## Consequências e riscos

- Dois Runs do mesmo workspace trabalhando ao mesmo tempo podem cada um passar do zero em uma chamada.
- Um Run terminado fora do workflow (sem `reportEnd`) mantém a reserva até uma varredura que ainda não existe.
- Uma chamada sem uso conhecido não é cobrada; a conciliação mede o erro.
- Um workspace que passa a ter plano no meio de um Run sem concessão nenhuma não é debitado dessas chamadas (linha `usage debit without a grant`).

## Como é conferido

- **Débito:** sombra igual à soma dos eventos, plano interno, assinatura, débito uma vez sob concorrência, saldo abaixo de zero com o razão igual à projeção, estorno uma vez, dois workspaces (`packages/domain/src/modules/billing/usage-debits.int.test.ts`); migration (`migrate.int.test.ts`).
- **Admissão:** recusa na transação com a mensagem guardada e a linha do sistema, chave desligada e plano interno, duas mensagens ao mesmo tempo com saldo para um Run, rajada em três Rooms sem deadlock, dois workspaces, "Try again" recusado (`packages/domain/src/modules/runs/run-admission.int.test.ts`).
- **Fim:** estorno da falha do provedor e liberação, limite sem estorno (`packages/domain/src/modules/runs/settle-run-credits.int.test.ts`).
- **Workflow:** saldo acaba no meio, para sem postar, a uma chamada abaixo de zero; Run dentro do saldo posta e libera a reserva (`apps/run-worker/src/workflows/run-credits.wf.test.ts`); replay (`agent-run.replay.test.ts`).
- **Routine:** disparo pulado e registrado, sem pausa (`packages/domain/src/modules/routines/routines.int.test.ts`). **Linha:** `apps/web/src/components/agora/room-run-attention.test.tsx`.
