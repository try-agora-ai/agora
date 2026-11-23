# ADR-0140: Os agents entram na call interna por um bridge de voz, um processo para todas as calls, que ouve cada pessoa na própria trilha

Status: proposta
Data: 2026-11-22
Origem: épico #1213 (#1216); completa o [ADR-0138](0138-call-interna-na-room-por-livekit.md) no ponto "os agents entram pelo bridge de voz da call"

## Contexto

O ADR-0138 pôs a call dentro da Room, num canal de áudio do LiveKit, e deixou os agents em `joining` até existir quem os levasse para o canal. No Meet, cada agent era um Chrome (Attendee) e a fala chegava pela legenda do Meet, uns 5 s atrasada e sem certeza de quem falou. No LiveKit, cada pessoa publica a própria trilha com a identidade do token que a API emitiu (`user_…`), e um programa pode entrar no canal com um token, como qualquer pessoa.

Faltava decidir: quem põe os agents no canal, com que biblioteca, como esse serviço fica sabendo das calls e como a fala ouvida chega ao log da Room sem que ele tenha banco.

## Decisão

- **Um serviço novo, `apps/call-bridge`, um processo para todas as calls.** Cada call tem uma sessão dentro dele, com todos os agents dela. Ficar num processo só é o que deixa a palavra única (ADR-0117) ser nossa e local na fatia seguinte, em vez de vários processos combinando pela rede.
- **Uma conexão por agent**, com nome e identidade próprios (`agent_…`, `kind = agent`), entrando com o token de agent que a API emite pela porta `CallMedia`. O bridge não tem a chave do LiveKit.
- **Só o primeiro agent que entra ouve**, e só as trilhas de pessoas (`user_…`): a trilha de um agent nunca é assinada nem transcrita (um agent acompanha o outro pelo texto do log, e a fala de um agent nunca chama outro, ADR-0117). Os outros agents não recebem trilha nenhuma.
- **`@livekit/rtc-node`** (Apache 2.0, conferido no `LICENSE` do pacote, 1.x), só em `apps/call-bridge/src/adapters/livekit/`, atrás da porta `MediaRoom`; o Biome recusa o import em outro lugar. O binário nativo vem por plataforma, sem script de instalação, e pede glibc (a imagem é Debian, como as outras). O áudio é lido em PCM mono a 24 kHz, a taxa da transcrição.
- **A API é a única fonte das calls.** O bridge não tem banco nem Valkey. A cada 2 s pergunta `GET /internal/call-bridge/calls` quais calls internas estão acontecendo, entra nas novas (`POST …/calls/:callId/join`, que devolve o endereço e um token por agent) e sai das que acabaram. Reiniciar o bridge é entrar de novo; se o canal o tirar (fechou, ou a rede caiu), ele volta depois de 10 s, se a call continuar. Um agent que não conseguiu entrar é tentado de novo a cada 10 s, com um token novo, sem tirar os que já entraram.
- **A fala volta pela API.** Por pessoa: o VAD por energia acha o fim do turno (600 ms de silêncio), a transcrição em tempo real (`gpt-live-transcribe`, porta `SpeechTranscriber`) devolve o texto, e o bridge manda `POST …/calls/:callId/utterances` com a identidade da trilha (`user_…`), o texto, a duração e uma chave do turno. A API grava `call.utterance` pelo `appendEvent`, com `userId` e nome de quem falou; a mesma chave grava uma vez, e a numeração da chave sobrevive à volta da trilha e à troca da sessão de transcrição. Se a pessoa é ouvida decide o `canBeHeardInCall` no `policy`, com a filiação lida sob o lock da Room: quem não é membro ativo, ou foi removido enquanto a fala era gravada, não é gravado. Uma identidade de agent é recusada pelo contrato. Uma sessão de transcrição perdida (a conexão da OpenAI fechou) é trocada por outra na próxima fala da pessoa.
- **HTTP interno com token próprio.** As rotas `/internal/call-bridge/…` exigem `Authorization: Bearer <CALL_BRIDGE_TOKEN>` (32 caracteres ou mais, o mesmo valor na API e no bridge), comparado em tempo constante; sem o token configurado, ou sem a mídia das calls, respondem 404.
- **Presença dos agents pelo webhook do LiveKit.** `participant_joined` de um `agent_…` marca o agent `in_call`, e `participant_left`, `left`; ao contrário do bot do Meet, o estado volta a `in_call` quando o bridge o traz de novo. Quem vê é o servidor de mídia, então um bridge que caiu deixa os agents como `left`. A call não termina quando os agents saem: quem a mantém são as pessoas.
- **Latência por salto no log, sem conteúdo.** A cada fala: fim da fala → texto (`endToTextMs`), do fim do turno ao texto (`commitToTextMs`) e do texto à linha gravada (`textToWrittenMs`), com o modelo. Nem áudio nem texto vão para log ou telemetria, e não gravamos áudio.

## Alternativas rejeitadas

- **`@livekit/agents` (JS, Apache 2.0):** o modelo dele é um *job* por canal de mídia, despachado pelo servidor, com um agent por processo e o turno dele. Precisamos de vários agents no mesmo canal, num processo, com a nossa palavra única; do framework usaríamos só o que o `rtc-node` já dá.
- **A API avisar o bridge quando uma call começa:** exigiria um endereço do bridge na API e uma segunda rota autenticada no sentido contrário, e ainda assim o bridge precisaria perguntar ao voltar de uma queda. Perguntar a cada 2 s cobre os dois casos com uma direção só.
- **O bridge decidir a presença dos agents:** um bridge que cai não avisa que caiu. O webhook do servidor de mídia vê a saída de qualquer jeito.
- **Um processo por call** (como dizia o texto inicial da issue, corrigido): no Railway cada processo é um serviço; o que o relatório queria evitar, agents da mesma call se coordenando entre processos pela rede, a sessão por call já evita.
- **Pipecat:** traria Python ao stack para fazer o mesmo.

## Consequências

- **Um bridge por ambiente.** Dois processos entrariam com os mesmos agents; o LiveKit troca a conexão de mesma identidade, mas os dois ouviriam e mandariam as falas duas vezes (com chaves diferentes). Escalar pede repartir as calls entre instâncias, decisão para quando houver mais de um teste.
- **Até 2 s para os agents entrarem** numa call nova, o intervalo da pergunta (`CALL_BRIDGE_POLL_MS`).
- **Uma consulta a cada 2 s** em todas as calls ativas de todos os workspaces, pela função `dangerouslyListActiveInternalCalls`; só ids saem.
- **Privacidade:** o áudio de cada pessoa passa pelo LiveKit Cloud e pela OpenAI (transcrição) no teste.

## Como é conferido

- **Corrida** (`packages/domain/src/modules/calls/call-bridge.int.test.ts`): a remoção do membro esperando o lock da Room antes da fala; a fala não é gravada depois dela. `canBeHeardInCall` em tabela.
- **Rotas da API** (`apps/api/src/routes/call-bridge.routes.int.test.ts`): lista e token por agent, call encerrada fora da lista e 404, token errado ou ausente 401, sem bridge configurado 404, a fala de cada pessoa gravada como dela e uma vez, ninguém de fora da Room (no workspace ou em outro) gravado, identidade de agent recusada, fala de call encerrada 404, presença do agent pelo webhook e a call seguindo sem ele.
- **Bridge** (`apps/call-bridge`), contra fakes da API, da mídia e da transcrição: uma conexão por agent e só a primeira ouve; fala de pessoa gravada como dela, trilha de agent nunca ouvida, latência no log sem o texto; um agent que não entra não impede os outros e entra depois; a fala seguinte de quem teve a trilha de volta, ou a sessão de transcrição perdida, é gravada; sai da call encerrada e volta à call cujo canal o tirou.
- **Áudio gravado de duas pessoas** (`recorded-call.int.test.ts`): duas vozes diferentes, cada uma na própria trilha, em conversa; cada turno vai com a identidade de quem falou, sem juntar nem partir frases.
- **Adaptador HTTP da API** contra um servidor HTTP no lugar da API.
- **Imagem** (`scripts/smoke-images.sh call-bridge`): recusa subir sem o token, sobe só com variáveis de ambiente (o binário nativo carrega) e conversa com a imagem da API pelo token.

## Quando rever

- Mais de um bridge por ambiente, ou calls demais para um processo.
- O LiveKit mudar a licença do `rtc-node`, ou ele deixar de ter binário para a plataforma do deploy.
- A frente fala-a-fala (ADR-0127) entrar: ela recebe as mesmas trilhas de pessoas, pela mesma porta.

## Em linguagem simples

Os agents agora entram na call de verdade: um serviço novo coloca cada agent no canal de áudio com o próprio nome, ouve cada pessoa no microfone dela e escreve na Room o que cada uma disse, com o nome certo. Ele não ouve os agents, só as pessoas. Se esse serviço cair, as pessoas continuam conversando; quando ele volta, os agents entram de novo.
