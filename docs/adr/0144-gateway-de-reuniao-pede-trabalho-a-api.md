# ADR-0144: O gateway de reunião pede trabalho à API por HTTP interno, uma reunião por processo, e diz ao canal da call quem fala na reunião

Status: proposta
Data: 2026-11-23
Origem: #1243 (fatia 2 do épico #1228); análise `~/brain/20-agora/agora/raw/2026-11-23-agent-em-reunioes-externas.md`; spike #1229
Emenda: ADR-0143 (como o gateway é acionado) e ADR-0138 (canal de dados só para o gateway)

## Contexto

O [ADR-0143](0143-agent-em-reuniao-externa-pelo-gateway-de-reuniao.md) pôs a porta `MeetingGateway` no domínio, com um fake, e deixou o serviço para esta fatia. A análise propunha acionar o gateway por uma fila do Temporal. A issue pede a opção mais simples que aguente **uma reunião por réplica**: cada reunião é um Chrome com janela (1 a 2 vCPU, cerca de 2 GB), e um travamento dele não pode derrubar outra reunião.

## Decisão

### Acionamento: a réplica livre pede trabalho

- **O gateway pergunta, a API não empurra.** Uma réplica livre chama `POST /internal/meeting-gateway/meetings/claim` a cada 2 s (`MEETING_GATEWAY_POLL_MS`). Uma réplica ocupada não pergunta. Assim "uma reunião por réplica" vem de graça, sem balanceador que saiba quem está livre. É o mesmo padrão do bridge de voz ([ADR-0140](0140-bridge-de-voz-da-call.md)).
- **A fila fica no Valkey da API.** O adaptador real da porta, `queuedMeetingGateway` (`packages/domain/src/modules/calls/meeting-gateway-queue.ts`), guarda em `attend` o pedido (link, nomes dos agents, token do canal) por 15 min, a validade do token, e o põe numa fila. `claimMeeting` toma o pedido mais antigo de uma vez só (`take`). Pedido de call que já acabou é descartado. Não há mudança de schema.
- **O estado relatado é o batimento.** O gateway chama `POST /internal/meeting-gateway/calls/:callId/state` a cada mudança e a cada 5 s. A API guarda o estado por 60 s. A resposta diz `leave: true` quando a call acabou ou pediu a saída (`leave` da porta). `denied`, `failed` e `left` encerram a call pelo sistema, e o `call.ended` gravado no log da Room leva `reason` (`meeting_denied`, `meeting_failed`, `meeting_left`).
- **O motivo entra em dois passos.** O contrato já aceita `reason` opcional, mas a API ainda não o envia: uma aba com o bundle anterior da web valida o payload de forma estrita e descartaria o evento. A fatia da web do épico passa a enviá-lo e mostrá-lo, quando todo bundle em uso já o lê.
- **Autenticação:** só o token `MEETING_GATEWAY_TOKEN`, comparado em tempo constante, como o do bridge. Sem ele, ou sem a mídia da call, as rotas e o início de call com link respondem 404. Um relato sobre uma call que o gateway não tomou responde 404.
- **O texto do aviso e o nome mostrado saem do domínio,** na resposta do `claim`: o gateway não decide nada de produto.

### O serviço `apps/meeting-gateway`

- **Uma reunião por processo,** com um Google Chrome com janela sob Xvfb, porque o Meet recusa navegador headless. O perfil do Chrome é efêmero por reunião: é criado numa pasta temporária e apagado no fim, em qualquer saída.
- **Terceiros atrás de portas, cada um no seu adaptador, com regra no Biome:**
  - `MeetingBrowser` (`adapters/browser/`): a biblioteca MIT da POC vendorizada em `apps/meeting-gateway/vendor/vibeconferencing-calls`, com o LICENSE, sem o SDK do Twilio e sem o host Electron (`VENDORED.md`), mais o `playwright-core`;
  - `CallChannel` (`adapters/livekit/`): o `@livekit/rtc-node`;
  - `AgoraApi` (`adapters/agora-api/`): HTTP.
- **Ciclo de vida:**
  - o anfitrião tem até 10 min para admitir, contados a partir de quando o convidado chega ao lobby; passado o prazo, o gateway relata `denied`;
  - `lobby-timeout`, `denied`, `auth-required`, `blocked-by-admin` e `bot-check` da biblioteca viram `denied`; o resto vira `failed`;
  - admitido, o gateway manda o aviso no chat. O aviso não tem opção de desligar; se não puder ser enviado, o gateway sai como `failed`. Antes de o aviso ser confirmado, nada da reunião vai ao canal (áudio, quem está, quem fala) e nenhum agent fala nela;
  - sai quando a reunião acaba ou o removem, quando só sobram bots (ou ninguém) por 60 s, quando alguém escreve "leave" ou "sair" no chat, quando a API pede, ou no teto de duração (`MEETING_GATEWAY_MAX_MINUTES`, 180 por padrão).
- **Nada de evasão.** Sem proxy, sem resolver CAPTCHA, sem trocar user agent nem impressão digital, e o convidado sempre visível como "<Agent> (Ágora IA)". A biblioteca original escondia a marca de automação do Chrome (`navigator.webdriver` falso, sem `--enable-automation`); na nossa cópia essas duas opções saíram (`VENDORED.md`). Se o Meet recusar o convidado por isso, a recusa vira `denied`. Voltar a esconder a marca só com decisão do fundador.
- **Logs:** só ids, estados e tempos (entrada, lobby, duração). Fala, chat, nomes, o aviso e o link nunca vão para log.

### Protocolo entre o gateway e o canal da call (para a fatia do bridge)

- **Identidade:** `meeting_<id da call sem prefixo>`, `kind = meeting`, com o token que a API emite em `startCall`.
- **Trilha:** uma trilha de microfone, `meeting`, com a mistura de todas as pessoas da reunião, em PCM mono a 48 kHz. A voz dos agents não entra nessa mistura.
- **O que o gateway ouve:** só as trilhas de `agent_…`; nunca a de uma pessoa da Room. Toca cada agent no microfone virtual da reunião, e o grafo de áudio da página mistura dois agents que falem juntos.
- **Quem fala:** mensagens de dados confiáveis no tópico `agora.meeting`, em JSON:
  - `{ "type": "participants", "at": <ms>, "names": ["Ada", …] }` a cada mudança da lista, sem o próprio convidado;
  - `{ "type": "speaking", "at": <ms>, "name": "Ada", "speaking": true }` a cada mudança.

  `at` é o relógio do gateway, em milissegundos desde a época Unix. Os nomes são os que a reunião mostra. O bridge os usa para nomear cada turno pela linha do tempo; o Ágora não grava essas mensagens.
- **Emenda ao ADR-0138:** o token de `kind = meeting`, e só ele, pode publicar dados (`canPublishData`). O de pessoa e o de agent continuam sem canal de dados.

### Emenda (#1255): como o bridge usa o protocolo

O protocolo fica como está; esta emenda registra como o bridge de voz o lê.

- **Relógios.** O bridge leva o `at` do gateway ao próprio relógio somando o menor `recebido − at` já visto (a diferença dos relógios mais a entrega mais rápida). Esse valor só diminui, então uma mensagem lenta não desloca a linha do tempo.
- **Nome de um turno.** Cada turno da trilha `meeting` (do VAD do bridge) recebe o nome de quem mais falou nele, com 500 ms de tolerância nas duas pontas. Se ninguém falava, ou se o segundo nome falou pelo menos metade do tempo do primeiro, o turno vai sem nome e a Room mostra "Participant". Quem sai da lista `participants` enquanto falava para de falar ali.
- **O que é gravado.** A fala de falante externo só é aceita pela API em call externa, depois de o gateway relatar `in_call` (o aviso já foi dado), e não depois de alguém pedir para parar de transcrever (`call.transcription_paused`), decidido sob o lock da Room. "<agent>, sai" encerra a call pelo sistema (`meeting_left`), e o gateway sai no relato seguinte.
- **Logs.** Só a contagem de turnos com e sem nome por call (`call session ended`); nomes e fala nunca.

## Alternativas rejeitadas

- **Fila do Temporal, com uma activity longa por reunião (a proposta da análise):**
  - o gateway passaria a precisar das credenciais do Temporal Cloud e de um worker;
  - o link da reunião iria ao histórico, ou o gateway buscaria o link pela API do mesmo jeito;
  - heartbeat e cancelamento repetiriam o que o relato de estado já faz.

  Volta a fazer sentido com a entrada agendada pelo convite de agenda (variante B) ou com volume.
- **A API chama o gateway por HTTP:** com N réplicas atrás de um balanceador, a API precisaria saber qual está livre, ou repetir até achar uma. Seria um despachante só para isso.
- **Um processo para várias reuniões:** um Chrome travado derrubaria as outras, e o perfil de uma reunião ficaria ao lado do de outra.
- **A biblioteca livekit-client dentro da página do Meet:** tiraria o áudio do Node, mas poria o nosso cliente WebRTC dentro da página de terceiro e fora da regra de adaptador.

## Consequências

- Uma reunião espera até 2 s por uma réplica livre. Sem réplica livre, o pedido espera até 15 min e então some, e a call fica ativa sem gateway até o varredor do run worker encerrá-la (#1270, abaixo).
- Um gateway que morre no meio deixa de relatar. Depois de 60 s, a porta responde `null` para o estado, mas a call continua ativa. #1270: o run worker encerra pelo sistema, com `meeting_failed`, a call externa sem relato do gateway há `CALL_GATEWAY_QUIET_AFTER_MS` (5 min por padrão) e sem pedido na fila, e a Room fica livre para outra call. A reentrada automática fica para uma fatia seguinte.
- Perder o Valkey perde os pedidos que esperavam, não as reuniões em andamento: o gateway em andamento continua relatando, e a API recusa o relato (404), o que o faz sair.
- O código que roda dentro da página do Meet (`page-audio.ts`) não tem teste no CI. A prova é ao vivo no staging, com o fundador.
- A imagem instala o Google Chrome do repositório do Google, que só guarda a versão corrente: a imagem não fixa a versão do Chrome.

## Como é conferido

- `apps/api/src/routes/meeting-gateway.routes.int.test.ts`:
  - o `claim` com nome, aviso e token `meeting_…`, tomado uma vez;
  - recusa encerrando só a call do próprio workspace, com o motivo no log da Room e fora da resposta da API;
  - `leave` depois do fim pela pessoa;
  - pedido de call encerrada não entregue;
  - 401 sem o token e 404 sem a configuração.
- `apps/meeting-gateway/src/gateway.int.test.ts`, com fakes de reunião, canal e API:
  - estados, aviso no chat e áudio nos dois sentidos;
  - recusa, lobby, prazo do lobby e pedido da API;
  - nada vai ao canal antes do aviso;
  - "leave" no chat, só bots, teto de duração e aviso que falha;
  - log sem link, nomes, chat nem aviso.
- `apps/meeting-gateway/src/meeting-rules.unit.test.ts`: o que conta como bot e como pedido de saída. `pcm.unit.test.ts`, `config.unit.test.ts` e `http-agora-api.adapter.int.test.ts` cobrem o resto.
- `packages/domain/src/adapters/livekit/livekit-call-media.unit.test.ts`: o token de `meeting` publica dados, e só ele.

## Quando rever

- Quando houver entrada agendada (convite de agenda) ou várias dezenas de reuniões ao mesmo tempo: aí a fila do Temporal, ou uma máquina por reunião (Fly Machines), volta à mesa.
- Quando a prova no staging mostrar que o Meet recusa o convidado que se mostra automatizado: aí o fundador decide entre esconder a marca ou outro caminho (Recall.ai, ADR-0143).

## Em linguagem simples

Cada cópia do gateway é um navegador que atende uma reunião por vez. Quando está livre, ela pergunta ao Ágora, a cada 2 segundos, se alguém pediu um agent numa reunião, e pega o pedido. Na reunião, ela aparece como "Atlas (Ágora IA)", avisa no chat que é uma IA transcrevendo para a Room e como mandá-la embora, e leva o som da reunião para a call. A cada 5 segundos, conta ao Ágora onde está. Se for recusada, a call acaba e a Room mostra o motivo.
