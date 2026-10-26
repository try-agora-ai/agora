# ADR-0037: O run cancelado posta o parcial com um aviso fixo ou nada e termina `cancelled`, o stream sem eventos é abortado e repetido, e o uso de uma chamada abortada fica desconhecido

Status: proposta; emendada pelo ADR-0040 (texto da linha de falha e de limite, Try again, o motivo fora da Room) e pelo ADR-0070 (parado por uma pessoa e retirado da fila, sem postar nada)
Data: 2026-10-16
Origem: #37 (decisões recomendadas na issue, tomadas pelo autor e abertas ao fundador no pull request)

## Contexto

A #18 fez do run um workflow no Temporal, a #19 reteve a resposta até o post e a #20 deu ao run limites e falhas que terminam sem postar, com uma linha na Room até alguém dispensar (ADR-0036). Faltavam quatro casos. Um run cujo workflow é cancelado fechava `CANCELLED` sem gravar o que o agent já tinha escrito e ficava `working` no banco. O modelo real informa uso zero numa chamada abortada, embora cobre o que já mandou, e uma tentativa morta com o worker não informa nada. Um stream que para de mandar eventos segura a tentativa até o tempo máximo da activity (10 minutos), porque o heartbeat vai pelo relógio. E não havia uma tabela única dos desfechos.

## Decisão

- **Tabela de desfechos.** É a referência de todo desfecho do run; cada linha grava um `run.state_changed` pelo `appendEvent`.

  | Desfecho | Quando | Estado final e `run.outcome` | O que a Room mostra | Teste |
  | --- | --- | --- | --- | --- |
  | Concluído | O modelo terminou a resposta | `done`, `posted` | A resposta do agent, com `replyToSeq` | `agent-run.wf.test.ts` |
  | Falhou | Tentativas esgotadas ou recusa do provedor | `failed`, `model_unavailable`, `model_refused` ou `unexpected_error` | Nada postado; a linha "Atlas couldn't respond", sem o motivo e sem frase embaixo, com Try again e Dismiss, até alguém dispensar ou repetir (ADR-0040) | `run-limits.wf.test.ts`, `room-run-attention.test.tsx` |
  | Limite | Passos, tempo ativo ou custo | `limit_reached`, com o limite | Nada postado; a mesma linha "Atlas couldn't respond", com a frase do limite embaixo ("This message used too many resources.", "Too many steps, try narrowing down the question." ou "It took too long."), Try again e Dismiss (ADR-0040) | `run-limits.wf.test.ts`, `room-run-attention.test.tsx` |
  | Repetido | Quem pediu ou um admin clicou Try again na linha de falha ou de limite | O run repetido continua `failed` ou `limit_reached`, dispensado; o run novo nasce `queued` com `retry_of` e segue esta tabela | A linha some; o run novo trabalha e responde à mesma mensagem (ADR-0040) | `retry-run.int.test.ts`, `run-retry.wf.test.ts` |
  | Cancelado com texto | O workflow recebeu um pedido de cancelamento depois de o agent escrever | `cancelled`, `partial_posted` | Uma mensagem do agent com o texto parcial, uma linha em branco e "Atlas was stopped before finishing.", com `replyToSeq` | `run-outcomes.wf.test.ts`, `end-cancelled-run.int.test.ts` |
  | Cancelado sem texto | O mesmo, antes de qualquer texto | `cancelled`, `nothing_posted` | Nada postado; a linha "Atlas was stopped before finishing · nothing was posted", só com Dismiss, até alguém dispensar (sem Try again, ADR-0040) | `run-outcomes.wf.test.ts`, `room-run-attention.test.tsx` |
  | Expirado | O tempo máximo da activity ou do run, ou o stream sem eventos em todas as tentativas | `failed`, `timeout` | A linha de falha "Atlas couldn't respond", sem frase embaixo, com Try again (ADR-0040) | `run-outcomes.wf.test.ts`, `run-limits.wf.test.ts` |
  | Encerramento do worker | O worker para com a geração em curso | Nenhum: o estado não muda | Nada; outro worker gera de novo e o run termina por outra linha | `run-outcomes.wf.test.ts`, `worker-failure.wf.test.ts` |

- **"Expirado" é `failed` com `timeout`**, não um estado próprio: a Room tem uma linha só de falha, e o motivo diz o resto.
- **O aviso de interrupção é "<nome do agent> was stopped before finishing."**, em inglês qualquer que seja a língua da conversa, com o nome da versão do agent que o run usou. Ele vai na mesma mensagem do texto parcial, gravado por `postRunReply`, o único que posta como agent e que passa pelo `checkBeforePost` (ADR-0035). Na mesma mensagem, quem lê a Room depois, e o próprio agent no run seguinte, sabem que a resposta não está inteira; uma mensagem de sistema à parte pediria um tipo novo de autor no log.
- **Cancelado sem texto mostra a linha da #20**, com Dismiss para quem pediu e para os admins da Room. O índice parcial dos runs com linha, o check de Dismiss e `GET /rooms/:roomId/runs/attention` passam a incluir `cancelled` com `nothing_posted`; um cancelado com parcial não tem linha, porque o aviso já está na mensagem.
- **O workflow decide o desfecho pelo motivo do Temporal.** A activity do modelo recebe `{ keepPartial: true }` do workflow novo. Com `cancelRequested`, ela devolve `{ kind: "cancelled", text }` em vez de lançar; com `workerShutdown`, continua lançando, e o Temporal repete a tentativa em outro worker. O workflow, cancelado, roda `markRunWorking` (idempotente, para o run cancelado ainda na fila) e `endCancelledRun` dentro de `CancellationScope.nonCancellable`, e termina `CANCELLED` como foi pedido. Os passos que gravam o fim depois da geração (`postReply`, `endRun`) também rodam em `nonCancellable`: um cancelamento que chega entre a geração e o post não deixa o run `working`. Um cancelamento que chega com a resposta já pronta posta a resposta inteira, porque o run terminou. A rede de segurança da #20, que cancela só o escopo da geração, continua terminando `failed` com `timeout`, sem postar o parcial.
- **`patched("run-outcomes-37")`.** O Run Worker está no staging (#189); uma execução aberta da versão anterior refaz os passos da #20 (`runBefore37`), e só as novas seguem estes. A activity só devolve o parcial a quem pede `keepPartial`, então o workflow antigo, que não pede, continua recebendo o cancelamento como antes. O ramo antigo sai quando nenhum run iniciado antes do deploy estiver aberto.
- **Uso desconhecido, nunca zero.** A porta `AgentRuntime` ganha `{ kind: "aborted", text }`, sem `usage`: o adaptador do pi devolve o texto da chamada em curso, lido do stream. A activity devolve `usage: { known: false }` no cancelamento e `usage: { known: true, … }` numa resposta, e todo resultado do modelo leva `cost: { microUsd, complete }`. Os detalhes do heartbeat (ADR-0036) ganham `unknownUsageCalls` e `callOpen`: uma chamada abortada soma um, e a tentativa seguinte soma um quando a anterior parou com uma chamada aberta (o worker morreu). O span do modelo de uma chamada abortada sai sem tokens nem custo. No registro do run da #22 (ADR-0038), a coluna `unknown_usage_calls` guarda a mesma contagem, escrita por `generateRunReply` ao fim de cada tentativa com `greatest`, como o resto do gasto: acima de zero, o `cost_micro_usd` do run está incompleto.
- **Limite de inatividade do stream.** A porta ganha `onProgress`, chamado a cada evento do stream. A activity rearma um temporizador a cada evento; passados `RUN_STREAM_IDLE_TIMEOUT_MS` (60 s, a calibrar) sem nenhum, ela aborta a chamada pelo mesmo sinal do cancelamento e lança `ModelStalled`, repetido pela política de retry da #20; esgotadas as tentativas, o workflow o classifica como `timeout`.
- **O registro do run (#22) conta os desfechos novos.** O run cancelado entra em `GET /runs` e em Manage → Runs como `cancelled` (rótulo "Cancelled", filtrável), e a activity que o termina o relata às métricas e ao alerta de custo diário, como as que terminam os outros. O stream inativo termina `failed` com `timeout`, já coberto.
- **Observabilidade, por linhas de log** como as da #19 e da #20, sem conteúdo: "run model call retried" (tentativa maior que 1), "run model usage unknown", "run model stream stalled" e o "run state changed" com `cancelled` e o motivo.

## Alternativas rejeitadas

- **Estado próprio `expired`:** daria à Room duas linhas para o mesmo problema; o motivo `timeout` já separa os casos no registro.
- **Aviso de interrupção como evento de sistema à parte:** o log não tem mensagem de autor `system`, e o agent leria no run seguinte um parcial sem saber que foi cortado.
- **Gravar o parcial e o estado fora de `nonCancellable`:** o workflow cancelado recusa todo passo novo e fecha `CANCELLED` com o run `working` (o que a issue relata).
- **Devolver o parcial também no encerramento do worker:** o encerramento ordenado não é desfecho; o run seria cancelado sem ninguém pedir.
- **Heartbeat por evento do stream no lugar do relógio:** o cancelamento só chega numa resposta de heartbeat, e um modelo de raciocínio fica minutos sem emitir; o relógio continua, e o limite de inatividade é um temporizador à parte.
- **Contar o uso de uma chamada abortada pelos caracteres recebidos:** seria uma estimativa sem o preço real de entrada; recuperar o custo real junto ao provedor fica fora do escopo da issue.
- **Mudar sem `patched()`, como a #19 e a #20:** o staging já tem o worker, e um run aberto na hora do deploy falharia no replay.

## Consequências

- Migration `0015_run_cancelled`: troca os checks de `run` (estado, `finished_at`, `outcome`, motivo, Dismiss), recria o índice parcial dos runs com linha e acrescenta `unknown_usage_calls` (`NOT NULL DEFAULT 0`, sem reescrever a tabela). Os runs terminados antes ficam com zero.
- O contrato de `GET /runs` aceita e devolve `cancelled`, `partial_posted` e `nothing_posted`; a contagem de chamadas de uso desconhecido fica no domínio e ainda não sai na API nem na tela.
- `run.state_changed` cresce por adição: `cancelled` com `reason` e `requestedBy`. Leitores antigos dos outros estados não mudam.
- O resultado da activity do modelo muda de forma (`usage.known`, `cost`); o workflow antigo só lê o texto.
- `traceModelCall` aceita resposta sem `usage`.
- Um modelo de raciocínio que fica mais de 60 s sem emitir evento nenhum é abortado e repetido; o valor fica em configuração para calibrar.

## Como é conferido

- `apps/run-worker/src/workflows/run-outcomes.wf.test.ts`: cancelar com parcial grava uma mensagem com o aviso e termina `cancelled`; cancelar antes do texto não grava mensagem e termina `cancelled` com `nothing_posted`; encerrar o worker não grava parcial e outro worker conclui; o uso abortado sai desconhecido e o custo incompleto; um 5xx com uso informado deixa o custo completo; o stream travado é abortado e repetido; travado em todas as tentativas termina `failed` com `timeout`; a activity que passa do tempo máximo termina `failed` com `timeout` e uma linha.
- `apps/run-worker/src/workflows/worker-failure.wf.test.ts`: o worker morto no meio da chamada deixa o custo incompleto.
- `apps/run-worker/src/workflows/run-record.wf.test.ts`: o run cancelado fica registrado `cancelled` com `partial_posted`, uma chamada de uso desconhecido, e é relatado ao terminar; o stream travado uma vez e depois postado, e travado nas duas tentativas, registra as chamadas de uso desconhecido. `packages/domain/src/modules/runs/report-finished-run.int.test.ts`, `apps/api/src/routes/runs.routes.int.test.ts` e `apps/web/src/screens/Manage.runs.test.tsx`: o cancelado no relatório, na rota (com filtro) e na tela.
- `apps/run-worker/src/workflows/replay.wf.test.ts` (ADR-0038): os históricos da fila e dos desfechos gravados com o workflow atual, o cancelamento incluído, e os de antes da #37 em `histories/before-37/`, com e sem os interceptadores.
- `apps/run-worker/src/workflows/agent-run.replay.test.ts`: três históricos gravados com o workflow de antes da #37 (resposta postada, recusa do provedor, cancelamento durante a geração) são reexecutados no código atual sem erro de não determinismo; sem o `patched()`, o do cancelamento falha.
- `packages/domain/src/modules/runs/end-cancelled-run.int.test.ts`: repetir não duplica; só espaços não posta e a linha é listada e dispensável; um run já `done` continua `done`; outro workspace não encontra o run.
- `packages/domain/src/adapters/pi/pi-agent-runtime.adapter.int.test.ts`: o aborto devolve o texto já escrito, avisa cada evento e o pi informa uso zero.
- `apps/web/src/components/agora/room-run-attention.test.tsx` e `packages/telemetry/src/trace-model-call.unit.test.ts`.

## Quando rever

Quando uma pessoa puder parar um run pela tela (o cancelamento passa a ter autor), quando o limite de 60 s se mostrar curto para os modelos em uso, ou quando o provedor permitir recuperar o custo de uma chamada abortada.

## Em linguagem simples

Se o trabalho de um agent é interrompido, o que ele já tinha escrito entra na conversa com a frase "Atlas was stopped before finishing."; se não tinha escrito nada, a conversa mostra uma linha dizendo isso, até alguém dispensar. Se o provedor de IA fica mudo por um minuto, o serviço desiste daquela tentativa e tenta de novo. E quando não dá para saber quanto uma chamada interrompida custou, o sistema anota que o custo está incompleto, em vez de anotar zero.
