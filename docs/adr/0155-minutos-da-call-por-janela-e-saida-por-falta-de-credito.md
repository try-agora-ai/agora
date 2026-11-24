# ADR-0155: Os minutos da call viram eventos de uso por janela de 1 minuto, com preço por minuto na nossa tabela, e a call sem crédito perde os agents depois de 5 minutos

Status: proposta
Data: 2026-11-24
Origem: #1339, fatia 7b do épico #1317 (discovery `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing.md`, §1.2, §2.2 e fatia 3b). Emenda o [ADR-0145](0145-tabela-de-precos-nossa-e-caminho-de-cobranca-do-run.md) (a tabela ganha preços por minuto) e se apoia no [ADR-0148](0148-evento-de-uso-por-chamada-ao-modelo-do-run.md) e no [ADR-0151](0151-debito-admissao-e-parada-por-falta-de-creditos.md). Usa as rotas internas do [ADR-0140](0140-bridge-de-voz-da-call.md) e do [ADR-0144](0144-gateway-de-reuniao-pede-trabalho-a-api.md).

## Contexto

O fundador pediu que o uso das calls seja medido e cobrado. Nada do que uma call consome era medido por workspace: a transcrição de cada pessoa (`gpt-live-transcribe`), a voz do agent pelo pipeline (`gpt-realtime-2.1-mini`), a sessão fala-a-fala de cada agent (`gpt-live-1`, ADR-0139) e o Chrome do gateway numa reunião externa. Quem vê esse uso são dois serviços sem banco, o `call-bridge` e o `meeting-gateway`; o saldo e os eventos de uso moram no banco da API.

## Decisão

- **Preço por minuto na tabela nossa.** `packages/domain/src/modules/billing/call-usage.ts` dá o preço de um minuto de cada uso, com o modelo, a fonte e a data, e a versão `AUDIO_PRICES_VERSION`:

  | Uso (`source`) | Modelo | US$ por minuto | Fonte |
  | --- | --- | --- | --- |
  | `call_transcription`, por pessoa (ou pela faixa única da reunião externa) | `gpt-live-transcribe` | 0,017 | página da OpenAI, 2026-11-24 |
  | `call_voice`, por agent, minuto de áudio dito pelo pipeline | `gpt-realtime-2.1-mini` | 0,05 | **suposição**: o teto da faixa US$ 0,02–0,05 do discovery, para o custo nunca ficar abaixo do real |
  | `call_session`, por agent, minuto de sessão aberta | `gpt-live-1` | 0,05 | ADR-0139 e página da OpenAI, 2026-11-24 |
  | `meeting`, minuto do gateway na reunião | `meeting-gateway` | 0,002 | **suposição**: um Chrome de 1–2 vCPU e 2 GB, ~US$ 0,10 por hora (discovery de 2026-11-23); a transcrição da reunião é medida como `call_transcription` |

  O custo de uma janela é ⌈milissegundos × preço ÷ 60.000⌉ µUSD. O preço é escolhido pelo tipo de uso, não pelo modelo que o serviço diz usar: trocar o modelo do bridge pede mudar a tabela no mesmo pull request.
- **Medição nos serviços, por janela de 1 minuto (UTC).** O bridge soma, por call e por pessoa ou agent: o áudio de cada pessoa enviado à transcrição (só a fala, que é o que o transcritor recebe), o áudio de cada resposta dita pelo pipeline, e o tempo de cada sessão fala-a-fala aberta. O gateway soma o tempo na reunião, do `in_call` até sair da reunião (o tempo que a API leva para ouvir que ele saiu não conta), e tenta de novo, até três vezes, o envio dos últimos minutos. A janela que termina é enviada; a que está em curso fica para depois; a última vai quando a call some da lista ou o serviço para. Cada call tem um medidor só no bridge, que sobrevive às sessões dela: um agent retirado e trazido de volta no mesmo minuto conta uma vez.
- **Rota interna, com token, idempotente.** `POST /internal/call-bridge/calls/:callId/usage` e `POST /internal/meeting-gateway/calls/:callId/usage`, atrás dos tokens que já existem (`CALL_BRIDGE_TOKEN`, `MEETING_GATEWAY_TOKEN`), fora do nginx (`/api/internal/` já para lá) e no `origin-check`. Corpo: `windows` com o uso, quem usou por id público (`user_…`, `agent_…` ou `call_…`), o início do minuto e os milissegundos. Cada serviço só relata o que mede (o gateway nunca a voz de um agent), e um agent precisa ser da call. A resposta é `{ leave }`.
- **Um evento de uso por janela.** `usage_event` ganha as origens `call_transcription`, `call_voice`, `call_session` e `meeting`, e as colunas `call_id`, `user_id`, `quantity_ms` e `window_start`; `run_id`, `agent_id`, `room_id`, `requested_by` e `call_index` passam a aceitar nulo, com `usage_event_run_shape_check` exigindo os cinco num evento de Run (combinado com a #1338, que acrescenta as origens de modelo fora do Run). A chave é `call_<id>:<origem>:<quem usou>:<minuto>`: reenvio não duplica, e janelas fora de ordem somam certo. O autor do evento é quem começou a call, a Room é a da call. Sem chave estrangeira para `call` nem para a pessoa, como o `run_id` do ADR-0148.
- **Débito pela regra do Run.** Cada janela vira um débito em `usage_debit` (`run_id` nulo) pela mesma função do Run (`debitUse`): ⌈custo × multiplicador ÷ 10⌉ milicréditos, em sombra com `BILLING_ENFORCEMENT=off` ou no plano interno. O multiplicador é o de voz (`BILLING_MULTIPLIER_VOICE`) para as três origens da call e o de reunião (`BILLING_MULTIPLIER_MEETING`) para o gateway, 3 por padrão (ADR-0145), agora lidos também pela API.
- **Janela perdida fica como uso desconhecido.** Nos usos contínuos (`call_session` e `meeting`), toda janela de uma sessão aberta tem tempo; uma janela que chega depois de um buraco grava antes, para cada minuto que falta, um evento com `usage_known = false`, custo zero e débito `unknown_usage`, com a chave do minuto mais `:unknown`. O relato real que chega atrasado tem a chave sem o sufixo e ainda entra; o desconhecido nunca é cobrado. Nos usos por rajada (`call_transcription` e `call_voice`), um minuto sem relato é silêncio, e o buraco não diz nada: ali a garantia é o próprio bridge, que guarda a janela até a API aceitar.
- **Sem crédito, com a chave ligada.** Depois de gravar as janelas, a API olha o saldo do workspace (sempre livre em sombra). Sem saldo gastável, a call ganha `call.credits_out_at` (migration) e a Room recebe, uma vez, o evento de sistema `call.out_of_credits` ("This workspace is out of credits: agents leave this call within 5 minutes, and new calls start without them"), sob a trava da Room. Cinco minutos depois, a resposta do relato é `leave`: o bridge encerra a sessão da call (os agents saem e a escuta para, porque quem ouve é o primeiro agent), e o `join` da call passa a não dar nenhum agent. O gateway sai da reunião, e a call de reunião termina como `meeting_left`. As pessoas de uma call interna continuam falando entre si pelo LiveKit. Crédito de volta antes ou depois limpa a marca, e o próximo `join` traz os agents. Uma call nova sem crédito (sem nenhum minuto gravado e sem nenhum agent que já esteve nela, pelo webhook da mídia) começa com a carência gasta e não leva agents; a call em andamento sem uso cobrado ainda tem os 5 minutos.

## Alternativas rejeitadas

- **A API medir pelo começo e o fim da call:** a API não sabe quando cada pessoa fala nem quando uma sessão de voz cai, e cobraria a call parada.
- **Relato por evento (cada fala, cada resposta):** muitas requisições por minuto, e a chave por fala dependeria da ordem em que o bridge as ouviu. A janela de 1 minuto é a unidade de preço dos provedores.
- **Preencher o buraco com a mesma chave do minuto:** o relato atrasado do minuto (o bridge reenviando depois de uma falha) cairia no `ON CONFLICT` e o uso real sumiria.
- **Tabela de minutos à parte:** duplicaria o débito, a leitura por origem e o canário; o `usage_event` já é o registro de todo uso que custa.
- **Derrubar a call inteira sem crédito:** a call entre pessoas não custa transcrição nem voz, e o fundador decidiu que as calls ficam livres; só o que custa (agents e transcrição) sai.

## Consequências e riscos

- Mudar o modelo de transcrição ou de voz no bridge sem mudar a tabela cobra pelo preço antigo. A revisão confere a tabela junto do `config.ts` do bridge.
- O aviso e a saída vêm na resposta de um relato. Sem nenhum uso no minuto (ninguém falando, sem sessão de voz), o bridge manda um relato vazio por minuto só para ouvir o `leave`; então a saída chega no máximo um minuto depois de vencer a carência.
- Um bridge que morre perde as janelas que ainda não enviou: no máximo o minuto em curso e as que a API recusou. Nos usos contínuos, a próxima janela marca o buraco como desconhecido; nos por rajada, a perda é silenciosa.
- A mídia do LiveKit (US$ 0,0005 por pessoa ou agent conectado, por minuto) não é medida: a issue lista as quatro origens acima.
- Uma call cujo crédito acaba, volta e acaba de novo recebe um segundo aviso (a chave do evento leva o instante da marca).

## Como é conferido

- **Domínio:** reenvio sem duplicar e fora de ordem somando certo; buraco de sessão gravado como desconhecido e relato atrasado contado; dois workspaces; cada serviço só com o próprio uso; canário de nome de pessoa fora do log e do evento; aviso uma vez, saída depois de 5 minutos, crédito de volta; call nova sem crédito sem agents e chave desligada sem mudança (`packages/domain/src/modules/calls/call-usage.int.test.ts`); migration (`migrate.int.test.ts`).
- **Rotas:** token, reenvio, agent de outro workspace, minuto fora do início (`apps/api/src/routes/call-bridge.routes.int.test.ts`, `meeting-gateway.routes.int.test.ts`); `origin-check.int.test.ts`.
- **Bridge, com relógio controlado:** janela por minuto e na virada (`apps/call-bridge/src/metering/call-meter.unit.test.ts`); fala e resposta relatadas, reenvio depois de falha, sessão por minuto e última janela no fim, saída pedida pela API (`apps/call-bridge/src/call-usage.int.test.ts`).
- **Gateway, com relógio controlado:** minutos na reunião, a última no fim e saída por falta de crédito (`apps/meeting-gateway/src/gateway.int.test.ts`).
