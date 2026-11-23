# ADR-0139: A voz do agent na call pode ser uma sessão fala-a-fala, atrás da porta VoiceSession, que só conversa e delega o trabalho ao Run; o nosso portão decide quem tem a palavra

Status: proposta
Data: 2026-11-23
Origem: épico #1213 (#1218). Vem da proposta do spike `spike/1043-gpt-live` (lá numerada ADR-0127, número que na `development` é de outra decisão), refeita para a call interna no LiveKit do [ADR-0138](0138-call-interna-na-room-por-livekit.md) e o bridge de voz do [ADR-0140](0140-bridge-de-voz-da-call.md). Decisão do fundador de 2026-11-22: o teste já usa a frente fala-a-fala, não só o pipeline.

## Contexto

Com o #1217, o agent fala na call pelo pipeline: a fala da pessoa vira texto, o workflow da call escolhe o agent (portão do ADR-0117 e `take-call-turn`), o Run responde e o bridge lê a resposta em voz alta (`StreamingSpeech`). Tudo passa pelo Run, mas a pessoa espera calada até a primeira sílaba da resposta, que depende do Run inteiro.

O spike do #1043 (track C, `experiments/gpt-live/`) mediu o GPT-Live-1 (`v1/live/sessions`, full duplex, US$ 0,05 por minuto de sessão) com delegação `client`:

- confirmação de uma pergunta delegada em 1,6 s, e resposta delegada em 3,6 s com o GPT-6 Luna no lugar do Run;
- interrupção atendida em 0,7 a 1,6 s;
- sozinho, o modelo errou 10 de 25 decisões numa cena de grupo difícil (entrou com o nome dito em terceira pessoa, falou por cima de alguém, respondeu a uma pergunta "para alguém"); com o nosso portão pelas regras de chamado do ADR-0117, zero entradas audíveis indevidas em 4 rodadas.

O ADR-0118 recusava voz para voz porque ela fala por fora da memória, das permissões e dos portões do Run. A delegação `client` resolve isso se o modelo nunca trabalhar sozinho.

## Decisão

- **Porta `VoiceSession` no bridge (`SpeechToSpeech.open` → `VoiceSession`).** Uma sessão por agent da call, aberta quando ele entra no canal. A sessão ouve (`hear`), avisa uma delegação (`delegated`), devolve a voz que produz (`audio`) e recebe a resposta do Run (`answer`) ou a recusa (`refuse`). A primeira implementação é a OpenAI (`gpt-live-1`, delegação `client`), em `adapters/openai/openai-live-voice.ts`, por WebSocket do próprio Node, sem SDK; nenhum tipo do fornecedor aparece fora do adaptador.
- **A sessão recebe só as trilhas humanas.** As trilhas `user_…` que o bridge já ouve são misturadas num fluxo só (PCM mono a 24 kHz, quadros de 20 ms; quem completa um quadro dita o ritmo e o que os outros têm esperando é somado). Trilha de agent nunca entra (ADR-0117, regra 1). A sessão não recebe ferramentas nem o histórico da Room: só quem é o agent.
- **O modelo só conversa; quem trabalha é o Run.** Pedido de fato, decisão, data, resumo ou ação vira delegação. O Run continua sendo o de sempre: a fala da pessoa é transcrita pela nossa `SpeechTranscriber`, gravada na Room e entregue ao workflow da call, que escolhe o agent e roda o Run com memória, Tools e policy. A resposta do Run, já no log da Room pelo `appendEvent`, é o que a sessão diz, por `answer` na delegação aceita.
- **O nosso portão decide a palavra.** Uma delegação só é aceita quando a última fala de uma pessoa, gravada na Room nos últimos 6 s, chama aquele agent pelo nome (`callsByName`, a regra do ADR-0117) e nenhum outro. Com dois agents, só um tem a palavra; os outros têm a delegação recusada em até 2 s. A delegação aceita que não recebe resposta em 60 s é recusada (o workflow não escolheu o agent, ou ele está quieto).
- **Por padrão, quem está no canal de áudio da call só ouve a resposta do Run.** Tudo o que soa está no log da Room. O áudio que o modelo produz por conta própria é descartado.
- **A confirmação curta é opcional e espera decisão do fundador.** Com `CALL_VOICE_SESSION_ACKNOWLEDGE=on`, quem está no canal de áudio da call também ouve a confirmação de uma delegação aceita ("deixa eu ver"): no máximo 3 s, nunca por cima de uma resposta sendo dita, e uma por vez (a de outro agent corta a anterior). Essa frase não entra no log da Room. A pessoa que começa a falar corta a confirmação e a resposta na hora, como no #1217.
- **O pipeline é a reserva.** Uma resposta cujo agent não tem delegação aceita (o classificador do workflow escolheu o agent, o modelo não delegou, a sessão não abriu ou caiu) é dita pela `StreamingSpeech`, como no #1217. Também é o pipeline que diz a resposta quando a sessão cai ou fica muda antes da primeira sílaba dela. Sessão perdida é reaberta depois de 30 s.
- **Liga por variável.** `CALL_VOICE_SESSION=on` liga; o padrão é `off`, e tudo fica como no #1217. `CALL_VOICE_SESSION_MODEL` (`gpt-live-1`), `CALL_VOICE_SESSION_VOICES` (`marin,cedar`, uma por agent pela ordem, como `CALL_SPEECH_VOICES`) e `CALL_VOICE_SESSION_ACK_DELAY_MS` (opcional, a espera do modelo antes da confirmação) completam a configuração, com a mesma `OPENAI_API_KEY`.
- **Observabilidade sem conteúdo.** Contagem de delegações por desfecho (`agora.call.voice.delegation.count`: `accepted`, `refused`, `answered`, `expired`), latência do fim da pergunta à primeira sílaba da confirmação (salto `speech_to_acknowledgement` em `agora.call.reply.hop.duration`) e, como no #1217, os saltos até a primeira sílaba da resposta, agora com `live` no log. Nem áudio nem texto vão para log ou telemetria; não gravamos áudio.

## Alternativas rejeitadas

- **Deixar o modelo decidir quando falar:** errou 40% das decisões de grupo no spike, inclusive falando por cima de alguém.
- **Delegação `responses`, com a OpenAI rodando o backend:** passaria por fora do Run, da memória, das permissões e do `appendEvent`.
- **A delegação do modelo disparar o Run:** seriam dois gatilhos para a mesma fala (a delegação e a fala gravada) e dois portões. O gatilho continua sendo a fala gravada, e o workflow da call continua dono da vez.
- **Uma sessão para todos os agents:** perde o nome e a voz de cada agent, e a palavra única ficaria com o modelo.
- **Mandar a cada sessão só a trilha de quem fala no momento:** duas pessoas falando juntas chegariam uma depois da outra; a mistura mantém o tempo real.

## Consequências

- **Latência:** a confirmação chega em ~1,6 s (medida do spike, sem o transporte do LiveKit); a resposta continua dependendo do Run, mas a pessoa já ouviu que foi atendida. A medição real é da #1219.
- **Custo:** US$ 0,05 por minuto por agent com a sessão aberta: US$ 3 para dois agents numa call de 30 min, mais os Runs e a transcrição, que continua.
- **Sem a confirmação, o ganho de latência é menor.** A primeira sílaba continua dependendo do Run; a voz fica mais natural e a interrupção, a mesma. Ligar a confirmação, que não entra no log da Room, é decisão do fundador. Responder sozinho o que é simples, como o ADR-0127 do spike previa, pede uma rota interna para gravar a fala do agent e fica para depois, com decisão do fundador (mudança de contrato).
- **Fala e texto podem divergir:** o modelo parafraseia o resultado do Run e pode errar data ou número; as instruções pedem fidelidade, e o texto do Run na Room é a referência.
- **Contexto descartado:** o que o portão recusa fica no contexto do modelo e pode vazar numa resposta seguinte. A recusa (`thinking.append`) pede silêncio; medir na avaliação.
- **Vozes:** os nomes de voz do GPT-Live precisam ser conferidos no staging (#1219); o padrão reaproveita os do #1217.

## Como é conferido

- **Cenas com a sessão falsa** (`call-voice-session.int.test.ts`): agent chamado pelo nome confirma e diz a resposta do Run pela delegação, o outro agent é recusado e não soa; ninguém chamado, nenhuma voz e o pipeline diz a resposta; pessoa que começa a falar corta a confirmação; sessão que não abre deixa o pipeline falar. As cenas do #1217 continuam passando com a sessão desligada.
- **Adaptador** (`openai-live-voice.unit.test.ts`), contra um socket falso: sessão com delegação `client`, PCM a 24 kHz, voz e nome do agent, tradução de áudio, delegação, resposta e recusa.
- **Avaliação com o modelo real:** o harness do spike (`experiments/gpt-live/`, cenas `smalltalk`, `delegate`, `interrupt`, `group`, `hard`), com os limites zero entrada audível indevida nas cenas de grupo, p95 da confirmação abaixo de 2 s e p95 da resposta delegada abaixo de 5 s sem contar o Run.

## Quando rever

- Entrada audível indevida medida numa call real.
- p95 da primeira sílaba acima de 2,5 s numa call real.
- Custo por call acima do que o plano comporta, ou mudança de preço do fornecedor.
- O fundador decidir que o agent pode responder sozinho o que é simples (gravando a fala na Room).

## Em linguagem simples

Com isso ligado, cada agent tem um modelo de voz que ouve as pessoas da call e responde "deixa eu ver" em pouco mais de um segundo quando alguém o chama pelo nome. Ele não sabe nada da Room e não faz nada sozinho: quem pensa e responde é o agent de sempre, com a mesma memória e as mesmas permissões, e a resposta fica escrita na Room. O modelo de voz só a fala, de um jeito natural. Se ninguém chamou o agent, a voz dele não sai, mesmo que o modelo queira falar. Desligado, tudo funciona como antes.
