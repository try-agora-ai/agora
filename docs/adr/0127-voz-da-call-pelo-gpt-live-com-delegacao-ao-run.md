# ADR-0127: A voz da call é uma sessão GPT-Live por agent, que delega ao Run da Room, e o portão do ADR-0117 decide quem tem a palavra

Status: proposta
Data: 2026-11-14
Origem: épico #1043, spike `spike/1043-gpt-live` (track C). Revê o ADR-0118 na voz e na vez de falar. Decisão 3 do fundador (2026-11-14): se o GPT-Live funcionar com delegação ao Run, vira ADR revendo o ADR-0118.

## Contexto

No teste com a agent Dara num Meet real (staging), passaram cerca de 16 s entre a última palavra do fundador e a voz dela. Os tempos medidos foram:

- legenda final do Meet: ~5 s;
- portão, fila e Temporal: ~1,3 s;
- modelo: 7,6 s;
- polling: ~1,3 s;
- TTS do texto inteiro: 3,8 s;
- upload e reprodução: ~2 s.

O ADR-0118 rejeitou um modelo de voz para voz porque ele passaria por fora da memória, das permissões e dos portões dos Runs. O GPT-Live-1 (`gpt-live-1`, `v1/live/sessions`) muda isso.

**O que o GPT-Live-1 oferece:**

- é full duplex, por US$ 0,05 por minuto de sessão;
- cuida da vez de falar, da interrupção e da confirmação curta;
- com delegação `client`, entrega o trabalho de fato ao nosso backend. Ele avisa `session.delegation.created`, e nós devolvemos o resultado por `session.commentary.append`.

**Medido no spike** (`REPORT.md` do track C e `experiments/gpt-live/`; áudio pt-BR em ritmo real, sem o Meet no meio):

- small talk em 1,2 s (mediana);
- confirmação de uma pergunta delegada em 1,6 s;
- resposta de fato em 3,6 s, com GPT-6 Luna `effort: none` no lugar do Run;
- interrupção atendida em 0,7 a 1,6 s.

**Em grupo:**

- Sem nenhum controle nosso, o modelo errou 10 de 25 decisões numa cena difícil. Entrou quando o nome dela foi dito em terceira pessoa, falou por cima de alguém e respondeu a uma pergunta "para alguém".
- Com um portão nosso no bridge, pelas regras de chamado do ADR-0117 sobre a transcrição do próprio GPT-Live, não houve entrada audível indevida em 4 de 4 rodadas, sem custo de latência mensurável.

## Decisão

- **Uma sessão GPT-Live por agent na call, atrás da porta `VoiceSession`.**
  - Cada bot do Attendee manda o áudio misto da call por WebSocket (`websocket_settings.audio`, PCM16 a 24 kHz) a um serviço novo, o bridge de voz da call. O bridge repassa esse áudio à sessão da agent e devolve a voz ao bot (`realtime_audio.bot_output`), só nos trechos com voz.
  - A primeira implementação é a OpenAI (`gpt-live-1`, delegação `client`, voz pt-BR configurável).
  - O `gpt-realtime-2.1` é o plano B atrás da mesma porta.
- **O bridge é um serviço próprio, sem banco.**
  - É um processo de WebSocket de longa duração, fora do Temporal, porque a vez de falar se mede em milissegundos.
  - Fala com a API por HTTP interno autenticado: manda a transcrição, pede o Run e recebe a resposta.
  - Abre a sessão quando o bot entra na call e fecha quando ela termina, ou depois de um tempo sem a agent ter a palavra.
  - Acima de ~2 h, que é o limite da sessão, abre outra com o histórico em texto.
- **O GPT-Live só conversa; quem trabalha é o Run.**
  - A sessão não recebe ferramentas nem o histórico da Room. Recebe só a reunião (título, participantes) e quem é a agent.
  - Pedido de fato, decisão, data, resumo ou ação vira delegação.
  - Com a palavra, cada delegação pede um Run da call (`takeCallTurn`) com a requester da call, os mesmos portões, a memória e a policy de hoje.
  - A resposta do Run é gravada na Room pela API, como hoje, e vai ao GPT-Live por `commentary.append` para ser dita. O polling de `speakCallReply` e o TTS do texto inteiro saem do caminho da call.
- **O portão do ADR-0117 continua dono da palavra, agora no bridge.**
  - Ele lê a transcrição de entrada do GPT-Live, que chega em tempo real, segundos antes da legenda final do Meet.
  - Abre a palavra quando a linha chama a agent pelo nome (`callsByName`). Enquanto a linha ainda chega, valem só as regras do começo e do "nome,". A regra de fim de linha espera a linha terminar.
  - Fecha a palavra quando outra pessoa começa uma fala que não chama a agent, depois que ela respondeu.
  - Fora da palavra, o bridge descarta a voz do GPT-Live e recusa a delegação com um `thinking.append`, que também cancela a confirmação automática.
  - A entrada sem chamado segue o ADR-0117: o classificador propõe, e quando a decisão é falar o bridge pede a fala por `commentary.append`.
- **O que entra no log da Room:**
  - as falas das pessoas continuam vindo das legendas do Meet, que têm o nome de quem falou, como `call.utterance`;
  - a resposta do Run é postada como hoje;
  - as falas curtas que o GPT-Live diz por conta própria (cumprimento, confirmação) entram como `call.utterance` da agent pela API;
  - nada do conteúdo vai para logs nem telemetria.
- **Revê o ADR-0118:**
  - na voz, `SpeechSynthesizer` com mp3 deixa de ser o caminho da call;
  - na vez de falar, o controle de vez por Run e o "só a mais nova pode iniciar um Run" saem do workflow e passam ao bridge;
  - o resto do ADR-0118 continua: call como Room, um bot por agent, `MeetingBot`, requester, resumo depois e agenda por convite.

## Alternativas rejeitadas

- **Manter o pipeline atual com TTS em streaming (track B):** baixa a latência de ~16 s, mas segue preso à legenda final do Meet (~5 s) e não tem interrupção nem confirmação natural. Continua sendo o plano seguro enquanto este ADR não for implementado.
- **Delegação `responses`, com a OpenAI rodando o backend:** passaria por fora do Run, da memória, das permissões e do `appendEvent`.
- **Deixar o GPT-Live decidir sozinho quando falar:** errou 40% das decisões numa cena de grupo difícil, inclusive falando por cima de alguém.
- **`gpt-realtime-2.1` como primeira opção:** a API é em turnos com VAD, sem full duplex nem delegação nativa. Fica como plano B.
- **Uma sessão para todas as agents:** perde a identidade e a voz de cada agent (ADR-0118).

## Consequências

- **Latência:** confirmação em ~1,6 s e resposta em ~3,6 s mais o tempo do Run, no harness. Falta somar o transporte real do Attendee.
- **Custo:** US$ 0,05 por minuto por agent enquanto a sessão está aberta: US$ 1,50 por agent numa call de 30 min, US$ 4,50 com 3 agents, mais os Runs (centavos). Para reduzir: sessão sob demanda e fechamento por inatividade.
- **Contexto bloqueado:** o que o portão descarta fica no contexto do GPT-Live e pode vazar na resposta seguinte. É preciso corrigir por `instructions.append` ou mutar a entrada fora da palavra, e medir.
- **Fala e texto podem divergir:** o GPT-Live parafraseia o resultado do Run e pode errar data ou número, e às vezes responde do contexto sem delegar. O texto do Run na Room é a referência.
- **Várias agents:** a entrada do GPT-Live não diz quem fala, e uma agent ouve as outras. A regra 1 do ADR-0117 (fala de agent não aciona agent) pede o áudio por participante do Attendee (`per_participant_audio`) ou a lista de quem fala.
- **Peça nova:**
  - o bridge entra no modelo `architecture/` como `#construindo`;
  - o Attendee pode precisar de um patch para limpar a fila de saída numa interrupção, porque não existe mensagem para isso no commit fixado;
  - o termo novo do glossário ("bridge de voz da call") entra como proposta.

## Como é conferido

- **Avaliação de voz:** as cenas do spike (`smalltalk`, `delegate`, `interrupt`, `group`, `hard`) viram uma avaliação repetível, com estes limites:
  - zero entrada audível indevida nas cenas de grupo;
  - p95 da confirmação abaixo de 2 s;
  - p95 da resposta delegada abaixo de 5 s, sem contar o Run.
- **Testes de unidade:**
  - portão do bridge, com linha incompleta, vocativo em fragmento próprio e menção em terceira pessoa;
  - tradução das mensagens do Attendee e do GPT-Live.
- **Integração:** bridge ↔ API com dois workspaces, provando que a delegação de uma call nunca lê outra Room.
- **Medição num Meet real:**
  - fim da pergunta → primeira voz;
  - interrupção;
  - primeira sílaba depois de o microfone do bot ligar.

## Quando rever

- Entrada audível indevida medida numa call real.
- p95 da primeira voz acima de 2,5 s numa call real.
- Custo por call acima do que o plano comporta, ou a OpenAI mudar o preço por minuto.
- O GPT-Live passar a separar quem fala, ou ganhar controle próprio de "só quando chamado" que passe na cena difícil.

## Em linguagem simples

Hoje a agent espera a legenda do Meet ficar pronta, pensa, escreve a resposta inteira e só então a transforma em voz. Leva uns 16 segundos. Com o GPT-Live, um modelo de voz fica ouvindo a reunião, responde "deixa eu ver" em pouco mais de um segundo e passa a pergunta de verdade para a agent de sempre, com a mesma memória, as mesmas permissões e o mesmo registro na Room. Em uns três ou quatro segundos ele fala a resposta. Sozinho, porém, o modelo de voz se mete em conversa alheia, então as nossas regras de "foi chamada pelo nome?" continuam decidindo quando a agent pode falar. Isso custa cerca de 5 centavos de dólar por minuto por agent na call.
