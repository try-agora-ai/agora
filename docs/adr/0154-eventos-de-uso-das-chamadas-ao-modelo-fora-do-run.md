# ADR-0154: Cada chamada ao modelo fora do Run grava um evento de uso com a sua origem e vira débito pela regra do Run

Status: proposta
Data: 2026-11-24
Origem: #1338, fatia 7a do épico #1317 (discovery `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing.md`, §1.2 e fatia 3a da §9). Emenda o [ADR-0148](0148-evento-de-uso-por-chamada-ao-modelo-do-run.md) (só `source = 'run'`) e o [ADR-0145](0145-tabela-de-precos-nossa-e-caminho-de-cobranca-do-run.md) (o Output Checker, o juiz e as notas da call ainda sem preço). Usa o [ADR-0151](0151-debito-admissao-e-parada-por-falta-de-creditos.md).

## Contexto

Só as chamadas ao modelo dentro de um Run viravam evento de uso e débito. Ficavam de fora, sem medida nem cobrança, a manutenção da memória da Room (pelo runtime do agent), o juiz de turno do chat e da call (um só desde a #1328, `TurnJudge`), as notas da call e o Output Checker (por adaptadores próprios da OpenAI) e as assistências do editor: Metis nos editores de agent e de Skill e o "Write with AI" (pelo runtime do agent). Todas chamam o modelo no run-worker.

## Decisão

- **Mesma tabela, com a origem.** `usage_event.source` aceita `memory`, `turn_judge`, `call_notes`, `output_checker` e `assist`, além de `run`. Fora do Run, `run_id`, `agent_id`, `room_id`, `requested_by` e `call_index` são opcionais; o check `usage_event_run_shape_check` exige os cinco num evento `run` (combinado com a #1339, que acrescenta os minutos de call na mesma tabela). Cada evento guarda o que a chamada tem: o Output Checker o Run, a memória a Room, o juiz a Room e quem disse a linha (no chat) ou quem começou a call, a assistência quem pediu (e a Room do rascunho). `usage_debit.run_id` também fica opcional. Migration 0109.
- **Chave própria da chamada.** `<origem>:<sujeito>:attempt:<tentativa>:call:<n>`, com o mesmo índice único do ADR-0148. O sujeito é um id público (`room_…`, `call_…`, `run_…`, `user_…`): o juiz do chat usa a Room, o da call a call. A tentativa é a da activity no Temporal (execução do workflow, activity e número da tentativa, como no ADR-0148); numa assistência, o id da pergunta, que o Valkey entrega uma vez. Replay não executa activity; uma nova tentativa faz chamadas novas, que o provedor cobrou de novo, e grava as suas.
- **Preço nosso também nos adaptadores da OpenAI.** O juiz de turno, as notas e o Output Checker leem o `usage` da Responses API (cache lido separado da entrada, raciocínio dentro da saída) e calculam o custo pela `model-prices.ts`, com a versão do preço e o caminho `api`. Criar um desses adaptadores com um modelo sem preço lança erro, e o run-worker não sobe, como o runtime do agent no ADR-0145. As portas ganham `usage` opcional, aditivo; a do Output Checker ganha `model`.
- **Débito pela mesma regra.** `recordModelUsage` grava o evento e, logo depois, o débito com a mesma chave, pelo mesmo núcleo do débito do Run (`debitUsage`): débito-sombra com `BILLING_ENFORCEMENT=off` ou no plano `internal`, aplicado com a chave ligada e plano próprio, `no_grant` sem concessão. O multiplicador é o de texto (`BILLING_MULTIPLIER_TEXT`, ou o geral), lido pelo run-worker em `deps.billing.multiplier`. Um evento só é gravado com uso conhecido. Uma resposta recusada ou fora do formato (o juiz, as notas, o Output Checker) foi cobrada pelo provedor: o erro do adaptador leva o uso, e quem chama grava o evento do mesmo jeito.
- **Sem crédito, com a chave ligada.** `hasModelCredits` diz se o workspace ainda pode gastar fora do Run: sempre em sombra; senão, só com saldo acima de zero.
  - **Memória:** `inspectRoomCheckpoint` devolve um atraso de um minuto, e o workflow do checkpoint dorme e inspeciona de novo. Antes de cada chamada ao modelo (extrator, cada verificação, cada lote do resumo), o passo grava o uso das anteriores e confere o crédito; sem ele, para com `out_of_credits`: a manutenção não move o cursor e o resumo guarda os lotes já feitos. O workflow não publica depois de uma manutenção pausada e volta a inspecionar; sem `patched()`, porque nenhum histórico anterior tem essa resposta.
  - **Juiz de turno (chat e call):** `judgeWithCredits` não entrega o juiz ao `decideTurn`, que decide como sem juiz configurado: a linha aberta fica entre as pessoas, e a linha `turn judge paused` diz por quê. O agent chamado pelo nome, ou o de uma pessoa sozinha com os agents, segue para o Run, cuja admissão responde pelos créditos (ADR-0151). A linha seguinte pergunta de novo.
  - **Notas da call:** `writeCallNotes` responde `out_of_credits` com quando perguntar de novo (15 minutos); o workflow da call dorme e pergunta de novo, sem prazo, dobrando a espera até uma hora: as notas saem até uma hora depois de o crédito entrar, e um workspace meses sem crédito acrescenta poucos eventos por dia ao histórico. Sem `patched()`: um histórico anterior nunca tem essa resposta, então o replay não muda.
  - **Assistências:** a API recusa antes de chamar o run-worker, com `out_of_credits` (HTTP 402), código novo e aditivo na lista de problemas. A recusa vem depois das conferências da Room: uma Room que a pessoa não vê responde 404. O "Write with AI" passa por `rewriteDraftWithCredits`, no módulo `metis`, que entrega a conferência ao `rewriteDraft`: o módulo `rooms` não importa o `billing`, cujas tabelas importam as dele, e a ordem de avaliação desse ciclo quebrava a carga dos módulos.
  - **Output Checker:** é medido e debitado, sem pausa: roda em sombra depois do Run postado.
- **Leitura por origem.** `usageCostBySource` soma, desde uma data, por origem: eventos, custo em µUSD e os milicréditos dos débitos (aplicados ou em sombra), menos os estornos. É a leitura que a tela de Billing vai usar.
- **Observabilidade.** O contador `agora.billing.usage_events` passa a ver as origens novas pela chamada `deps.billing.onUsageEvent`, que o run-worker liga à telemetria (o domínio não importa a telemetria). As linhas `usage event recorded` e `usage debit recorded` levam a origem e números, nunca o sujeito nem conteúdo (ADR-0014).

## Alternativas rejeitadas

- **Uma tabela por origem:** a soma por origem, o débito e a conciliação teriam de juntar várias tabelas; o check de forma separa o Run do resto na mesma tabela.
- **Medir no adaptador, por um decorador da porta:** o adaptador não sabe o workspace, a Room nem a tentativa; o domínio sabe, e a gravação fica no caso de uso.
- **Pausar o juiz e as notas pela admissão do Run:** o juiz e as notas não são Runs; a reserva de 5 créditos seria maior que a chamada.
- **Notas pausadas esperando um sinal de crédito:** pediria ao módulo de billing conhecer as calls; a espera no workflow é local e termina sozinha.
- **Gravar a assistência no domínio junto da resposta:** os testes e os fakes do Metis usam ids que não são de um workspace; a activity grava o que a função devolve, e o domínio decide a chave.

## Consequências e riscos

- Uma chamada da memória abortada pelo tempo limite não traz uso: não vira evento.
- Uma assistência cuja activity falhar depois da resposta perde o evento: a pergunta já saiu do Valkey e a nova tentativa não chama o modelo.
- A memória sem crédito acumula atraso; ao voltar o crédito, os lotes seguem o limite de 500 eventos por passo.

## Como é conferido

- **Billing:** um evento e um débito por chamada sob concorrência, soma por origem, dois workspaces, débito aplicado com a chave ligada, quem pode gastar (`packages/domain/src/modules/billing/model-usage.int.test.ts`); migration (`migrate.int.test.ts`).
- **Adaptadores:** custo pela nossa tabela com cache e raciocínio, partida recusada sem preço (`packages/domain/src/adapters/openai/*.adapter.int.test.ts`).
- **Juiz de turno:** na call, um evento por chamada, uma vez por tentativa, canário sem conteúdo, dois workspaces, pausa sem crédito (`packages/domain/src/modules/calls/call-speech.int.test.ts`); no chat, o evento, o canário, dois workspaces e a pausa (`packages/domain/src/modules/runs/take-chat-turn.int.test.ts`).
- **Notas:** um evento, uma vez, canário, espera e retomada com crédito (`packages/domain/src/modules/calls/write-call-notes.int.test.ts`); workflow que pergunta de novo (`apps/run-worker/src/workflows/call-session.wf.test.ts`).
- **Output Checker:** um evento por tentativa, canário, dois workspaces (`packages/domain/src/modules/runs/check-run-reply.int.test.ts`).
- **Memória:** cada chamada, também a de um passo que falhou, canário, atraso sem crédito e nada com a chave desligada (`packages/domain/src/modules/memory/memory-usage-events.int.test.ts`).
- **Assistências:** um evento por chamada, uma vez (`apps/run-worker/src/activities/agent-assists.int.test.ts`); recusa 402 (`apps/api/src/routes/agents-assist.routes.int.test.ts`, `room-draft-rewrites.routes.int.test.ts`).
- **Contador:** `packages/telemetry/src/usage-metrics.unit.test.ts`.
