# ADR-0117: A vez dos agents numa conversa: regras em código para o óbvio, um juiz para o resto, no chat e na call

Status: proposta
Data: 2026-11-12
Origem: #1045
Revisões propostas: #1307 (2026-11-23), a voz da call; #1328 (2026-11-24), um decisor só para chat e call

## Contexto

O épico #1043 (agent em call) e o épico #526 (agent proativo nas Rooms) precisam da mesma decisão: dado o que acabou de ser dito, algum agent responde? Nenhum modelo de voz é confiável em conversa de grupo: no MSI-Bench (2026-09), o melhor acerta 67%, e o erro típico é responder antes de ser chamado. O laboratório da #526 mostrou que regras fixas antes do modelo pegam a maior parte dos casos e que o modelo lida mal com passagem de tempo.

A primeira versão (2026-11-12) deixava o agent entrar sem ser chamado só com algo concreto a acrescentar, fundamentado no prontuário ou numa Collection. Numa call de staging em 2026-11-23, nenhum agent respondeu a 11 falas, nem a "alguém me ouve?", e a #1307 trocou a regra da voz por conversa natural, com regra e juiz próprios. No chat, só a menção chamava um agent: o portão da #1045 nunca foi ligado (#540).

Em 2026-11-24 o fundador pediu uma estrutura só, natural, para chat e call: o agent entende, sem ser chamado pelo nome, quando a fala é para ele ou para o grupo em que ele está, e entra como numa conversa entre pessoas, sem virar ruído.

## Decisão

- **Um decisor de turno, `decideTurn`, no módulo `participation`.** Recebe o trecho recente (até 20 linhas), quem está presente (pessoas e agents, com a descrição do catálogo de cada agent) e o canal (`text` ou `voice`), e decide para todos os agents de uma vez: `speak` (ou `raise_hand`, na call configurada assim) ou `silent`, com um motivo de lista fechada e o estado seguinte de cada um. Função pura, salvo o juiz: não lê banco nem relógio, e não grava texto em log. O retrato é de uma Room só e sem linha posterior ao momento da decisão.
- **Regras em código decidem só o inequívoco, sem latência, nesta ordem** (decisão do fundador, 2026-11-24, depois de três rodadas de revisão em que cada regra de palavras abria outro caso de linguagem: regra nova só para o que não depende de escolha de palavras; o resto vai ao juiz, que a avaliação mede):
  1. linha de agent nunca aciona agent (sem laço entre agents);
  2. pedido de silêncio com o nome do agent: ele fica fora (1 h no chat, 10 min na call; chamado de novo, responde);
  3. chamado por @menção, ou pelo nome em vocativo ("Atlas, …", "oi Atlas", "…, Lumi?") ou abrindo uma pergunta direta ("atlas qual foi o valor"), tolerando erro de legenda e com nomes coordenados ("Atlas e Lumi, …"): só esses respondem, em qualquer modo. Agradecimento por nome não é chamado;
  4. fala que chama outra pessoa presente, do mesmo jeito, é dela;
  5. Room em "só quando chamado": ninguém mais entra, salvo quando o nome de um agent aparece na fala e o juiz a lê como dirigida a ele (`to_an_agent`): isso conta como chamado (#1354). A fala que só cita o agent, ou que o juiz lê de outro jeito, fica sem resposta;
  6. uma pessoa só: toda fala que não seja só agradecimento é para os agents; responde o que já conversava, ou o único; com vários, o juiz escolhe qual;
  7. na call, uma pergunta espera `CALL_QUESTION_WAIT_MS` (padrão 2 s) por uma pessoa antes de ir ao juiz (regra de tempo, #1307). O chat não espera.

  Vão ao juiz, e não a regra: continuação sem nome, cumprimento e "alguém me ouve?" na call, agradecimento, nome citado numa afirmação ("Atlas said…"), imperativo sem vírgula ("Atlas me manda o resumo"), nome no fim de pergunta sem vírgula ("did Bruno ask Atlas?", e na legenda da call "what was the churn lumi"), pergunta que cita o grupo, pedido a vários agents. Em "só quando chamado", um chamado que a legenda deixa sem vírgula e que não abre pergunta (imperativo, nome no fim) também vai ao juiz, só com os agents nomeados como candidatos (#1354); sem juiz (ausente, falho ou sem créditos), fica sem resposta.
- **O juiz decide o resto.** A porta `TurnJudge` (substitui `ProactivityClassifier` e `CallTurnJudge`) recebe canal, agents com descrição, pessoas, as últimas 10 linhas e se um agent precisa responder (`mustAnswer`, para uma pessoa só ou pergunta sem resposta). Devolve quem responde (um; vários só quando a fala pede) ou ninguém, e o motivo (`to_an_agent`, `to_the_group`, `agent_expertise`, `between_people`, `acknowledgement`, `already_answered`). Viés: responder ao que é dito ao agent ou ao grupo, inclusive pela especialidade e por pedido implícito; silêncio na conversa entre pessoas, inclusive pergunta ao grupo que só pessoas respondem ("alguém quer pedir pizza?"). Implementação: OpenAI (`TURN_JUDGE_MODEL`, padrão `gpt-6-luna`) pela Responses API, saída estruturada estrita, `store: false`, erro sem conteúdo (ADR-0014). Uma chamada por linha; falha ou demora (3 s na call, 5 s no chat) fecha em silêncio, sem nova tentativa.
- **Ligação.**
  - Chat: a menção segue o caminho de hoje, sem esperar decisor nenhum. O chat não guarda estado: lê as mensagens da última hora (em páginas, quantas houver), para que um pedido de silêncio ainda dentro do prazo seja visto numa Room movimentada; o juiz lê só as 10 últimas. Uma mensagem de pessoa sem menção numa Room com agents faz a API iniciar, depois do commit, um workflow curto por mensagem (`chatTurnWorkflow`, id pela Room e pelo `seq`), que roda `takeChatTurn` no Run Worker: decide e enfileira o run do escolhido, com a mensagem como gatilho e o autor como quem pede. Repetida, a vez acha o run e não decide de novo. Como a decisão sai fora da trava da Room (o juiz leva segundos), o run só é gravado se, sob a trava, o agent ainda estiver ativo na Room e abaixo do teto de pedidos em espera da menção (`AGENT_MAX_QUEUED_RUNS`, #383), e, numa entrada sem chamado, a Room ainda em `natural`. Chamado pelo nome, o agent responde também em "só quando chamado".
  - Teto contra ruído no chat: um agent que já escreveu 5 linhas nos últimos 10 minutos não entra sem chamado; chamado pelo nome ou com uma pessoa só, responde.
  - Call: `takeCallTurn` chama o mesmo `decideTurn` com o canal `voice`; um agent fala por vez (chamado pelo nome vence, depois o que já conversava, depois o primeiro trazido).
- **Interruptor por Room.** `room.turn_taking`: `natural` (padrão) ou `called_only` ("Agents in the conversation" em Settings, só admin da Room, `canChangeTurnTaking`). Vale no chat e nas calls da Room; na call, `CALL_PROACTIVITY` (`raise_hand`, `off`) ainda limita.
- **Observabilidade.** Cada decisão vai ao log `turn decided` com `channel`, `agentId`, `action`, `reason`, `via` (`rules` ou `judge`), `decideMs` e o número de pessoas, sem fala nem nomes; a contagem por motivo e canal sai desse log.

## Alternativas rejeitadas

- **A regra de 2026-11-12 no chat (entrar só com fato do prontuário):** na avaliação da #1328 ela atinge 22% de revocação no que é dirigido ao agent ou ao grupo. O fundador quer conversa natural.
- **Dois decisores, um por canal:** o chat e a call divergiam (a call respondia a agradecimento e escolhia o agent errado: precisão de 63,5%). Um decisor com o canal como dado mantém as regras iguais e as diferenças explícitas.
- **Só o modelo decide:** erra o que as regras acertam de graça (chamado, silêncio, agradecimento, laço entre agents) e custa uma chamada por linha.
- **Regra para pergunta ao grupo com um agent só:** respondia "alguém quer pedir pizza?"; a pergunta ao grupo vai ao juiz.
- **Regras de palavras para continuação, cumprimento, "vários agents" e relato ("Atlas said…"):** cada rodada da revisão da #1328 achou um caso de linguagem que a regra errava ("será que alguém…", "both channels"); não converge. O juiz decide, e cada caso novo entra no conjunto de avaliação.
- **Decidir na API, antes de responder à mensagem:** atrasaria o envio em ~2 s e a API não tem a chave do modelo; o Run Worker decide depois do commit.
- **Repetir a chamada quando o juiz falha:** a resposta chegaria depois do momento.

## Consequências

- O chat passa a ter agents que entram sem menção; uma mensagem sem menção numa Room com agents custa um workflow e, em cerca de 79% das vezes no conjunto de avaliação, uma chamada ao juiz (~2 s, ~US$ 0,0001).
- Saem `decideParticipation`, `decideCallTurn`, `ProactivityClassifier`, `CallTurnJudge` e os limites de intervalo e teto da #1045; o estado da call guarda os mesmos campos.
- Mudar uma regra ou o prompt do juiz é mudança deste ADR, medida pela avaliação.

## Como é conferido

- **Testes de unidade:** `decide-turn.unit.test.ts` (cada regra, o juiz, a falha do juiz, o laço entre agents, o agradecimento, o silêncio pedido, o tick da pergunta) e `addressing.unit.test.ts`.
- **Integração:** `take-chat-turn.int.test.ts` (o disparo sem menção, o run do escolhido, a vez repetida, o interruptor, dois workspaces), `call-speech.int.test.ts` e `openai-turn-judge.adapter.int.test.ts`.
- **Modelo real:** `bun run evals:turn-taking`, 175 casos sintéticos (pt-BR e inglês, texto e voz com erro de legenda, metade "responder" e metade "não responder"), três passadas. Rodada final de 2026-11-24 com `gpt-6-luna`, já com as regras só do inequívoco: 175 casos, precisão 98,6%, revocação 98,6% (por passada: 99,0/97,9, 99,0/99,0, 98,0/99,0); p95 de 0,28 ms pelas regras e 2,42 s pelo juiz; US$ 0,0141 por passada. A linha de base e cada ciclo estão na #1328.

## Quando rever

- Uma intervenção indevida medida numa Room ou call real.
- p95 do juiz acima de 2,5 s.
- Revocação ou precisão abaixo de 90% numa rodada da avaliação.
- Pedido de outro valor de silêncio ou de espera da pergunta.

## Em linguagem simples

Os agents agora participam da conversa como colegas, no chat e na call. Se alguém fala com o agent, mesmo sem dizer o nome dele ("e você, o que acha?"), pergunta ao grupo algo que ele sabe, ou pede ajuda num assunto da especialidade dele, ele responde. Se as pessoas estão conversando entre si, agradecendo ou combinando o almoço, ele fica quieto. Regras simples resolvem a maioria dos casos na hora; nos outros, um modelo barato da OpenAI lê a conversa e a descrição de cada agent e diz quem responde, em cerca de 2 segundos e por uma fração de centavo. Quem preferir pode deixar a Room no modo "só quando chamado".
