# ADR-0117: Quando ninguém chamou o agent, regras em código decidem primeiro, e um classificador só propõe

Status: proposta
Data: 2026-11-12
Origem: #1045
Revisão proposta: #1307 (2026-11-23), a voz da call

## Contexto

O épico #1043 (agent em call do Meet) e o épico #526 (agent proativo nas Rooms) precisam da mesma decisão: dado o que acabou de ser dito, o agent fica em silêncio, levanta a mão ou fala? Nenhum modelo de voz é confiável em conversa de grupo: no MSI-Bench (2026-09), o melhor acerta 67%, e o erro típico é responder antes de ser chamado. O laboratório da #526 mostrou que regras fixas antes do modelo pegam a maior parte dos casos e que o classificador lida mal com passagem de tempo. Entrada indevida custa mais do que entrada perdida.

## Decisão

- **Módulo `participation`, uma função pura.** `decideParticipation` recebe um retrato que o chamador já autorizou e devolve `silent`, `raise_hand` ou `speak`, com um motivo de lista fechada e os efeitos no estado do agent. O módulo não lê banco, não lê relógio e não grava texto em log.
- **O retrato é de uma Room só.** Ele é recusado se misturar workspace ou Room, ou se tiver uma linha posterior ao momento da decisão.
- **Regras em código decidem primeiro, nesta ordem:**
  1. linha de agent nunca aciona agent;
  2. chamado pelo nome, o agent fala, tolerando erros de legenda. Pedido de silêncio na mesma linha vence;
  3. em silêncio pedido, fica quieto até o prazo, salvo se chamado;
  4. `proactivity` desligada;
  5. linha dirigida a outra pessoa presente;
  6. pergunta sem destinatário: só é observada, e uma regra de tempo, não o modelo, decide se ficou sem resposta;
  7. alguém falando;
  8. intervalo depois de falar;
  9. teto de entradas por janela;
  10. mão já levantada;
  11. sem item relacionado do prontuário nem Collection, não entra sozinho (fundamentação, ligada por padrão).
- **Valores por perfil, num lugar só:**

  | Perfil | Intervalo depois de falar | Teto de entradas | Espera da pergunta | Silêncio pedido |
  | --- | --- | --- | --- | --- |
  | `room` | 10 min | 3 por hora | 5 min | 1 h |
  | `call` | 90 s | 4 em 30 min | 10 s | 10 min |

  Desde a #1307, a linha `call` só vale para o silêncio pedido (10 min); o resto da call segue a seção abaixo.

- **Classificador.** O que as regras deixam aberto vai à porta `ProactivityClassifier`, que propõe um motivo (`has_needed_fact`, `contradicts_record`, `unanswered_question`, `corrects_mistake` ou `nothing_to_add`) e uma nota de 0 a 1.
  - A nota vira mão levantada a partir de 0,80 e fala a partir de 0,95.
  - A primeira implementação é a OpenAI (`gpt-6-luna`) pela Responses API, com saída estruturada estrita, `store: false` e erro sem conteúdo (ADR-0014).
- **Falha do classificador:** o agent fica em silêncio naquela linha, sem nova tentativa. Uma resposta atrasada chega depois do momento da conversa.
- **Configuração de comportamento do agent (`proactivity`):**
  - `speak` (padrão): pode falar sozinho quando o classificador tem certeza;
  - `raise_hand`: entrada sem chamado nunca passa de levantar a mão;
  - `off`: só fala quando é chamado.
  - Chamado pelo nome, o agent sempre responde.
- **Decisões do fundador (2026-11-12):** o agent pode falar sozinho, e o pedido de silêncio vale por um tempo, não até o próximo chamado. Desde a #1307, a regra de só entrar sem chamado com algo concreto a acrescentar (fundamentação e classificador) vale **só no chat escrito**.

### A voz da call: conversa natural (#1307, proposta)

Numa call de staging em 2026-11-23, com uma pessoa e dois agents, nenhum respondeu a 11 falas, nem a "alguém me ouve?": o classificador do chat respondeu `nothing_to_add` e a pergunta ficou esperando. O fundador trocou a regra da voz por **conversa natural**. Na call, `decideCallTurn` (função pura do módulo `participation`) substitui `decideParticipation`:

1. linha de agent nunca aciona agent;
2. chamado pelo nome, tolerando erro de legenda (`callsByName`), responde; pedido de silêncio na mesma linha vence e vale 10 min;
3. fala que chama outra pessoa ou outro agent da call é dele;
4. em silêncio pedido, ou com `CALL_PROACTIVITY=off`, só responde quando chamado;
5. **uma pessoa só na call:** toda fala completa recebe resposta;
6. **duas pessoas ou mais:** cumprimento ao grupo recebe resposta; pergunta espera `CALL_QUESTION_WAIT_MS` (padrão 2000 ms) por uma pessoa; sem resposta, a claramente dirigida ao grupo ("alguém sabe…", "does anyone…") é respondida pela regra, e a outra vai ao juiz (um "você" nela pode ser a outra pessoa), que lê a pergunta pelo `seq`, não a última mensagem da Room;
7. qualquer outra fala, com duas pessoas ou mais, vai à porta `CallTurnJudge`: um modelo pequeno (`CALL_JUDGE_MODEL`, padrão `gpt-6-luna`), chamado uma vez por linha, diz se a fala é para os agents (e qual responde) ou entre pessoas. O viés é responder; só a conversa claramente entre pessoas fica sem resposta. Falha ou demora acima de 3 s fecha em silêncio, sem nova tentativa.

Toda fala de pessoa tira a pergunta pendente, inclusive a dirigida a outra pessoa. O nome dito exatamente vence o parecido ("Alice" chama Alice, não Alise). Só contam e só podem ser chamadas as pessoas que estão na call: a API, que já fala com o servidor de mídia, lê quem está na call a cada fala e manda os ids ao workflow junto com a linha; se a mídia não responder, conta quem já falou na call.

Sem intervalo depois de falar, sem teto e sem exigência de prontuário na voz. Um agent por vez: chamado pelo nome vence; depois o escolhido pelo juiz; depois o que já conversava com as pessoas; depois o primeiro trazido. Os outros ficam em silêncio (`floor_taken`), sem levantar a mão.

O motivo de cada decisão fica no log `call turn decided` (`reason`, `via` `rules` ou `judge`, `peopleInCall`, `decideMs`), sem fala nem nomes; a contagem por motivo e por call sai desse log.

## Alternativas rejeitadas

- **Só o classificador decide:** erra justamente o que as regras acertam de graça (chamado, silêncio, tempo) e custa uma chamada por linha.
- **Modelo de voz para voz decide e fala:** o melhor acerta 67% em grupo e passa por fora da memória, das permissões e dos portões.
- **O classificador decide também a pergunta sem resposta:** modelos erram a passagem de tempo, então a espera fica no código.
- **Repetir a chamada quando o classificador falha:** a resposta chegaria depois da conversa, e o custo dobraria nos piores momentos.
- **Silêncio até o próximo chamado, sem prazo:** um "fica quieto" no começo da reunião apagaria o agent pela call inteira (decisão do fundador).

## Consequências

- Calls (#1052) e Rooms (#540) passam a usar a mesma decisão, e o módulo pode ser testado sem banco nem modelo.
- O chamador guarda o estado do agent (silêncio, mão levantada, entradas, pergunta pendente) e aplica os efeitos devolvidos.
- Passa a ser proibido decidir entrada sem chamado fora deste módulo, assim como pôr no modelo uma regra de tempo.
- Mudar um valor de perfil ou limiar é mudança deste ADR, medida pela avaliação.

## Como é conferido

- **Testes de unidade, em tabela:** `addressing.unit.test.ts`, `decide-by-rules.unit.test.ts`, `decide-participation.unit.test.ts` e, para a voz, `decide-call-turn.unit.test.ts`, cada regra com seu limite exato.
- **A voz de ponta a ponta no domínio:** `call-speech.int.test.ts` (uma pessoa e dois agents, duas pessoas com pergunta e com juiz, juiz que falha) e `openai-call-turn-judge.adapter.int.test.ts`.
- **Adaptador:** `openai-proactivity-classifier.adapter.int.test.ts`, contra a OpenAI simulada, com canário de conteúdo nos erros.
- **Modelo real:** `bun run evals:participation`, com 20 cenas em português e inglês, de call e de Room, e três passadas. A rodada de 2026-11-12 deu:
  - zero entradas indevidas;
  - 21 de 21 entradas esperadas;
  - p95 de 0,12 ms pelas regras e de 1,99 s pelo classificador;
  - US$ 0,007 nas três passadas.
- **Ainda não ligado a Rooms:** isso é da #540. A call usa a regra da voz desde a #1307.

## Quando rever

- Uma entrada indevida medida numa call ou Room real.
- p95 do classificador acima de 2,5 s.
- Um classificador próprio (o Jev) pronto para substituir o adaptador.
- A configuração `proactivity` ganhar tela e pedidos de outro valor de prazo.

## Em linguagem simples

Antes de um agent falar sem ser chamado, um conjunto de regras simples confere se faz sentido: ninguém está falando, ele não falou há pouco, ninguém mandou ele ficar quieto, e ele tem algo do histórico da Room para sustentar o que vai dizer. Só então um modelo barato da OpenAI dá uma nota. Com nota alta, ele levanta a mão; com nota altíssima, fala. Se mandarem ele ficar quieto, ele fica por um tempo, mas sempre responde quando chamado pelo nome. Cada decisão custa uma fração de centavo e leva cerca de 2 segundos. O risco é ele entrar quando não devia; a avaliação mede isso a cada mudança.
