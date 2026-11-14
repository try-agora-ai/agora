# ADR-0127: A call fala e escuta em tempo real: modelo próprio para a resposta, voz por WebSocket servido pela API Node e escuta pelo áudio de cada pessoa na call

Status: proposta
Data: 2026-11-14
Origem: épico #1043, rodada de latência da demo (fundador mediu ~16 s da última palavra à voz do agent na call `call_01a1da75…` de staging). Emenda o ADR-0118 (voz por mp3 e escuta pelas legendas); mantém o ADR-0019 (Node 24 como runtime da API).

## Contexto

Os ~16 s se dividiam em: legendas do Meet ~5 s, portão e fila ~1,3 s, modelo 7,6 s (GPT-5 com raciocínio), espera por polling ~1,3 s, TTS do texto inteiro 3,8 s e upload do mp3 até tocar ~2 s. O `gpt-4o-mini-tts` é descontinuado em 2027-01-06. O Attendee aceita áudio em tempo real por WebSocket, mas o bot é o cliente: quem fala com ele precisa servir um WebSocket. Em staging, só o nginx do `web` é público.

## Decisão

- **Resposta da call com modelo próprio.** O Run de uma call usa `CALL_REPLY_MODEL` (padrão `gpt-6-luna`), com o menor raciocínio que o modelo aceita, no máximo `CALL_REPLY_MAX_OUTPUT_TOKENS` (150), sempre pela chave da API (`route: "api"` na porta `AgentRuntime`, sem a assinatura do workspace), independente do modelo do agent no chat. O contexto marca o início da reunião e trata o trabalho anterior da Room como fundo.
- **Sem polling.** O workflow da call espera a resposta numa activity só, acordada pelo aviso da Room no Valkey (com releitura a cada 1 s, porque o aviso pode se perder). Passados 90 s, o Run é parado em nome de quem iniciou a call, para não segurar a vaga do agent na agenda da Room.
- **Voz em streaming.** A resposta falada é limpa (sem emoji, até ~300 caracteres terminando numa frase) e lida frase a frase pelo `gpt-realtime-2.1-mini` na Realtime API (texto entra, PCM sai), pela porta `StreamingSpeech`. Cada pedaço vai no canal do agent da call no Valkey. O mp3 (`SpeechSynthesizer`) continua como reserva, com `CALL_SPEECH_MODE=file` ou bot sem socket.
- **WebSocket servido pela API Node, com `@hono/node-ws`** (traz o `ws`), num app Hono próprio atrás da interface `BotAudioHost`, na rota `/internal/meeting-bot/audio/<token>`. O token é `workspaceId.callAgentId.HMAC`, com o segredo do webhook do bot, conferido antes do upgrade. Em staging, o bot entra por `wss://<web>/api/internal/meeting-bot/audio/<token>`, com o nginx do `web` passando `Upgrade`/`Connection`. O runtime segue Node 24 (ADR-0019).
- **Escuta pelo áudio, atrás de `CALL_TRANSCRIPTION=audio`** (padrão `captions`). O bot que ouve manda o áudio de cada pessoa na call pelo mesmo socket. Na API, por pessoa:
  - um detector de voz por energia, sem dependência, fecha o turno após 600 ms de silêncio;
  - o `gpt-live-transcribe` transcreve, pela porta `SpeechTranscriber`;
  - o texto vira `call.utterance` pelo mesmo `receiveMeetingBotEvent`, com o nome vindo dos eventos de presença e de fala.
  
  A voz dos agents não é transcrita. As legendas são descartadas enquanto o socket de quem ouve está aberto, e voltam sozinhas se ele fechar. A API passa a ter `OPENAI_API_KEY`, usada só para isso.

## Alternativas rejeitadas

- **Servidor WebSocket próprio (RFC 6455 escrito à mão):** é menos uma dependência, mas mais código de protocolo para manter e testar. O fundador preferiu a biblioteca.
- **Bun como runtime da API, pelo WebSocket nativo:** o ADR-0019 mantém o Node pela telemetria e pelo Temporal.
- **Sinal do Run para o workflow da call:** ensinaria o Run da Room sobre calls. O aviso da Room no Valkey já existe e chega em milissegundos.
- **Espera fixa (debounce) antes de cada turno**, para perguntas divididas em duas legendas: somaria tempo a todo turno. Em vez disso, o gatilho do Run passa à última linha seguida do mesmo falante, e o turno espera (até 2,5 s, uma vez) só quando quem falou ainda está falando.
- **Fim de turno do próprio modelo de transcrição:** o `gpt-live-transcribe` não tem detecção de turno (nem `server_vad` nem `semantic_vad`).
- **Pacote de VAD com modelo (Silero, WebRTC VAD):** é uma dependência a mais. A energia bastou na medição. Fica para quando houver ruído real.
- **Transcrever no Run Worker:** o áudio chega no socket da API; levá-lo pelo Valkey custaria ~32 KB/s por pessoa falando.

## Consequências

- **Latência medida:**
  - primeiro áudio 0,55–0,76 s depois da resposta, contra 3,8 s do mp3;
  - última palavra até o texto da linha ~1,0–1,3 s, contra ~5 s das legendas.
- **Ainda não medido numa call real:** do upload até tocar.
- **Custo:** cada bot mantém um socket com a API e manda o áudio misturado da reunião (16 kHz, descartado hoje). Com `audio`, há uma sessão de transcrição por pessoa que fala, fechada após 5 min de silêncio.
- **O socket pode cair:** o mp3 e as legendas voltam como reserva sozinhos.
- **Segredos:** a API passa a guardar uma chave da OpenAI quando a escuta é por áudio.
- **Versão do workflow:** `callSessionWorkflow` mudou sem `patched()`. Uma call aberta durante um deploy pode quebrar no replay; isso foi aceito para a demo.
- **Desenvolvimento local:** um patch do Attendee aceita `ws://` só com `AGORA_ALLOW_WS_AUDIO=true`, definido só no compose.

## Como é conferido

- **Testes de integração:** `call-latency`, `speak-call-reply`, `take-call-turn`, `call-audio` e `call-listening` (`*.int.test.ts` em `packages/domain/src/modules/calls`).
- **Testes de unidade:** `voice-activity`, `spoken-text`, os adaptadores `openai-realtime-speech`, `openai-live-transcriber` e `attendee-meeting-bot`.
- **Workflow:** `apps/run-worker/src/workflows/call-session.wf.test.ts`.
- **API com cliente real:** `apps/api/src/sockets/meeting-bot-audio.int.test.ts`.
- **Proxy:** `scripts/check-sse-proxy.mjs`, no smoke das imagens, exige que a location do socket passe o upgrade sem buffer.
- **Falta:** medir numa call real do Meet, e o WER com vozes reais antes de `audio` virar padrão.

## Quando rever

- p95 da última palavra à voz acima de 4 s numa call real.
- WER da escuta por áudio pior que o das legendas.
- Ruído que gere turnos falsos.
- O Attendee mudar o protocolo do socket.
- O `ws` ou o `@hono/node-ws` pararem de acompanhar o `@hono/node-server`. O peer declarado hoje é `^1.19`, e usamos a 2.x, que funciona porque o pacote não o importa.

## Em linguagem simples

O agent agora responde numa call em poucos segundos em vez de dezesseis. Ele usa um modelo rápido só para falar na reunião, começa a falar a primeira frase enquanto as outras ainda são geradas, e a voz chega ao robô da reunião por uma conexão aberta, em vez de um arquivo enviado inteiro. Opcionalmente, o agent também pode ouvir cada pessoa direto pelo áudio, em vez de esperar a legenda do Meet, o que tira mais uns quatro segundos. O custo é uma conexão aberta por robô e, na escuta por áudio, uma transcrição paga por pessoa que fala. Se algo falhar, ele volta sozinho ao jeito antigo.
