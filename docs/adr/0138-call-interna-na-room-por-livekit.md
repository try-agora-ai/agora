# ADR-0138: A call acontece dentro da própria Room, num canal de áudio do LiveKit atrás da porta CallMedia

Status: proposta
Data: 2026-11-22
Origem: épico #1213 (#1214); revê o [ADR-0118](0118-meet-call-is-a-room-meeting-bot-behind-a-port.md) no que toca mídia e bot

## Contexto

O ADR-0118 levava os agents ao Google Meet por um bot de reunião (Attendee), um Chrome por agent que lia as legendas do Meet. Na prática, esperávamos cerca de 5 s pela legenda final, não sabíamos com certeza quem falava e cada bot custava 1 a 2 vCPU. A call ficou desligada no lançamento (#1070), e o fundador pediu em 2026-11-22 uma call de voz dentro da própria Room, sem Meet, para um teste com 2 agents e 2 humanos no staging. A pesquisa (relatório de 2026-11-22 no brain, `raw/2026-11-22-call-interna.md`) comparou LiveKit, Jitsi, mediasoup, MiroTalk, Janus, Pion, BigBlueButton, Daily e Pipecat.

## Decisão

- **Um canal de áudio por call.** Uma call sem link do Meet tem `platform = 'livekit'` e abre um canal de áudio no servidor de mídia com o nome público da call (`call_…`). O resto do ADR-0118 continua: a call é uma Room, `call.started` e `call.ended` marcam começo e fim, só um admin ativo da Room inicia e quem inicia é a requester dos Runs da call.
- **Mídia atrás da porta `CallMedia`.** A porta abre e fecha o canal, emite o token de entrada de uma pessoa ou de um agent e verifica e traduz o webhook do servidor de mídia. Nenhum tipo do SDK aparece nela. A implementação é o LiveKit (servidor Apache 2.0), pelo `livekit-server-sdk` (Apache 2.0, conferido no `LICENSE` do pacote), só em `packages/domain/src/adapters/livekit/`; o Biome recusa o import em outro lugar.
- **LiveKit Cloud no teste, servidor próprio depois.** O plano grátis cobre o teste. Trocar para um servidor nosso é só trocar `LIVEKIT_URL` e a chave. O Railway não encaminha UDP, então o servidor próprio vai para uma VM com UDP.
- **Só membros ativos da Room entram.** `POST /rooms/:roomId/call/join` devolve o endereço do servidor e um token de 5 minutos para o canal de áudio da call, com a identidade `user_…` de quem pediu. A decisão é do `canJoinCall` no `policy`: membro ativo, qualquer papel. Uma Owner do workspace que não está na Room não entra, embora leia a Room. Quem não pode entrar recebe 404. O token só admite: quem já está dentro continua depois que ele expira.
- **Só voz.** O token só publica o microfone (sem câmera nem tela), ouve o áudio dos outros e recusa o canal de dados: o que a Room guarda passa pela API, não pelo servidor de mídia. Não gravamos áudio (sem Egress).
- **O webhook é verificado antes de ser lido.** O LiveKit assina cada webhook com um token da nossa própria chave de API, com o hash do corpo. Por isso não existe `LIVEKIT_WEBHOOK_SECRET`. A rota `POST /internal/call-media/webhooks` responde 401 a assinatura errada, sem ler nada, e 204 ao resto. A entrada e a saída de cada pessoa ou agent vão para o log estruturado, só com ids (`call_…`, `user_…`, `agent_…`); o servidor fechar o canal (vazio por 2 minutos depois da última saída, ou por 10 minutos sem ninguém entrar) encerra a call pelo sistema.
- **Fechar o canal é parte de encerrar.** Quando uma pessoa encerra a call, o canal fecha na mesma requisição; se o servidor de mídia falhar, a requisição falha e encerrar de novo tenta fechar outra vez (fechar um canal que não existe é sucesso). Se a call terminar enquanto o canal ainda abria, o início fecha o canal assim que ele abre. Quando é o sistema que encerra, uma falha ao fechar fica no log, e o servidor fecha o canal sozinho quando ele esvazia.
- **Sem `LIVEKIT_*`, as calls não existem.** Sem as três variáveis, todas as rotas de call respondem 404, mesmo com o bot do Meet configurado; os convites da agenda também. A API recusa subir com só parte delas.
- **Na web, o áudio fica atrás da porta `CallAudio`** (#1215). A Room fala com a porta (conectar com o token, quem está na call, quem fala, mudo, sair); a implementação é o `@livekit/components-react` com o `livekit-client` (Apache 2.0, conferidos no `LICENSE`), só em `apps/web/src/components/agora/livekit-call-audio.tsx`, e o Biome recusa o import em outro lugar. O código do LiveKit só é baixado quando alguém entra numa call, fora da carga inicial da web. Quem inicia a call entra nela na mesma ação. O navegador conecta direto ao servidor de mídia, e a CSP da web só abre o `connect-src` para o host de `CALL_MEDIA_URL` (o mesmo `LIVEKIT_URL` da API).
- **Os agents entram pelo bridge de voz da call** (#1216), com token de agent (`kind = agent`). Até lá, os agents de uma call interna ficam em `joining`, e o workflow da call não começa para ela.

## O que muda no ADR-0118

- **Mídia e bot:** a call nova não usa bot de reunião nem legenda do Meet; cada pessoa publica a própria trilha, com identidade.
- **Esquema:** `call.platform` aceita `livekit`; `call.meeting_url` passa a ser anulável, e uma constraint exige o link só numa call do Meet. A migration não perde dado: toda linha existente é do Meet e tem link.
- **Contrato:** `StartCallBody.meetingUrl` é opcional (sem ele, a call é interna), e `call.started.platform` ganha `livekit`, só por adição. Um `call.started` antigo continua lido como Meet.
- **Política:** `canStartCall` passa a depender de as calls estarem configuradas (a mídia), não de haver bot do Meet.

## O que sai

Nada do Meet foi apagado nesta fatia; o caminho com link continua no código, desligado sem as variáveis. O fundador autorizou limpar o legado, e a limpeza grande fica para uma issue à parte: o adaptador do Attendee e a porta `MeetingBot`, o webhook do bot, os convites da agenda, a voz por mp3 tocada pelo bot, as variáveis `MEETING_BOT_*` da API e do run-worker, e o diálogo "Add agent to call" com link do Meet na web.

## Alternativas rejeitadas

- **Jitsi Meet (Apache 2.0):** não tem SDK de bot; os agents voltariam a ser um Chrome por agent.
- **mediasoup (ISC) ou Pion (MIT):** só a biblioteca; teríamos de construir sinalização, canais de mídia e TURN.
- **MiroTalk (AGPLv3), Janus (GPLv3), BigBlueButton (LGPL):** licença copyleft ou produto pesado demais para embutir.
- **Daily:** sem saída para servidor próprio.
- **Pipecat:** traria Python ao stack para fazer o que o bridge em TypeScript faz.
- **Segredo próprio para o webhook:** o LiveKit não tem; assina com a chave da API.

## Consequências

- **Privacidade:** no teste, o áudio passa pelo LiveKit Cloud, um terceiro. Nada de fala vai para log nem telemetria, e não gravamos áudio.
- **Custo:** o plano grátis do LiveKit Cloud tem teto rígido, suficiente para o teste e não para uso contínuo.
- **Servidor próprio:** pede uma peça de infraestrutura fora do Railway, por causa do UDP.
- **Dois agents no mesmo canal:** o LiveKit não coordena quem fala; a palavra única continua sendo nossa (ADR-0117, `take-call-turn`), no bridge.

## Como é conferido

- **Unidade:**
  - adaptador do LiveKit contra um servidor simulado na rede: token com identidade, canal, tipo e validade certos; webhook com assinatura ausente, de outra chave, de outro corpo ou que não é token recusado; canal aberto e fechado, canal já fechado como sucesso;
  - `canJoinCall` em tabela;
  - leitura das variáveis `LIVEKIT_*`, todas ou nenhuma.
- **Integração:**
  - início sem link abre o canal e grava `call.started` com `livekit`;
  - entrada de membro, e 404 para quem está fora da Room, para a Owner fora da Room e para outro workspace;
  - fim fecha o canal; canal fechado pelo servidor encerra a call;
  - log de entrada e saída só com ids;
  - rotas de call em 404 sem `LIVEKIT_*`, com e sem bot do Meet.

## Quando rever

- O plano grátis não bastar, ou a call sair do teste: servidor LiveKit próprio numa VM com UDP.
- O LiveKit mudar a licença do servidor ou do SDK.
- Vídeo, convidado externo ou gravação: cada um pede decisão própria.

## Em linguagem simples

A call agora acontece dentro da própria Room, sem Google Meet. Cada call ganha um canal de áudio num serviço especializado (LiveKit), e só quem é membro ativo da Room recebe a chave para entrar. Quando a call termina, ou quando todos saem, o canal fecha sozinho. Os agents vão entrar nesse mesmo canal na próxima etapa.
