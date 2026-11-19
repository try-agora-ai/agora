# ADR-0136: Depois de uma recusa com motivo, o runtime exige do modelo primeiro a mesma Tool, mudada (novo pedido de aprovação); só se essa tentativa vier igual ou for impossível ele pode dizer por que não pode, e um porquê que só repete a recusa é barrado

Status: proposta
Data: 2026-11-19
Origem: #1113, reaberta duas vezes; emendado em 2026-11-19 depois da prova no staging da primeira versão. Emenda o ADR-0119 (o motivo da recusa chega ao run) e se apoia no ADR-0069 (a escrita pausa a geração e retoma depois da decisão).

## Contexto

O cartão de aprovação promete "Why? (optional) {agent} reads this and adapts." Desde o ADR-0119, o motivo chega ao modelo no lugar do resultado da ação, e a PR #1123 reescreveu o texto em volta dele para dizer ao modelo que peça de novo com a mudança ou diga por que não pode. No staging, com o GPT-6 Luna, isso funcionou em 2 de 2 tentativas em 2026-11-18 e em 0 de 2 em 2026-11-19: o modelo às vezes só relatava a recusa. Um texto depende de o modelo obedecer; a promessa do cartão precisa valer sem isso.

A primeira versão deste ADR (PR #1194) exigia uma chamada de Tool e aceitava duas saídas equivalentes: a mesma Tool mudada ou `cannot_follow_reason`. No staging, com o GPT-6 Luna, só 2 de 6 recusas com um motivo acionável geraram um novo cartão; nas outras 4 o modelo escolheu `cannot_follow_reason` e só repetiu a recusa ("não posso porque você recusou e indicou vercel/next.js"). Dada a escolha, o modelo continuou só relatando, agora por outra porta.

## Decisão

- **A retomada sabe que precisa se adaptar.** `resumeAfterDecision` responde `adapt: true` só para a recusa **com motivo** de um pedido de Tool. Recusa sem motivo, pedido expirado, pedido de conta (ADR-0078) e aprovação não mudam. O workflow do run passa ao `resume` da geração seguinte `adapt: { arguments }`, os argumentos do pedido recusado como a Tool os recebeu (os do cartão); um histórico de antes não tem o campo no resultado gravado e segue como era, sem patch.
- **O provedor não deixa o modelo responder só com texto, e o primeiro passo é a mesma Tool.** Com `adapt`, cada chamada ao modelo da retomada, até 3, exige uma Tool, até o modelo se adaptar:
  1. **A primeira chamada nomeia a Tool recusada** em `tool_choice` (`{ type: "function", name }` na OpenAI e no Codex, `{ type: "tool", name }` na Anthropic): o provedor só deixa o modelo chamar essa Tool. Com outros argumentos, ela pausa a geração e abre um novo pedido de aprovação no mesmo run, como qualquer escrita (ADR-0069).
  2. **`cannot_follow_reason({ blocker, reply })`**, uma Tool do próprio runtime, oferecida na lista durante toda a retomada (a lista não muda entre chamadas, por causa do cache do prompt), mas **aceita só depois** que o modelo de fato chamou a Tool recusada sem se adaptar (os mesmos argumentos, barrados; ou argumentos que a Tool recusou), e não só porque uma chamada a nomeou (um provedor pode ignorar o nome; enquanto o modelo não a chama, cada chamada forçada a nomeia de novo), ou quando essa tentativa é impossível (a Tool recusada não está entre as Tools da retomada, ou a API não sabe nomear uma função). Antes disso, ela é barrada com "Not available yet…". As chamadas forçadas seguintes vão com `tool_choice` obrigatório sem nome (`required` na OpenAI e no Codex, `any` na Anthropic) e aceitam as duas saídas.
  3. Aceita, o `reply` é a resposta postada na Room, e a geração termina sem novo pedido. É barrada quando o `reply` está vazio ou quando o `blocker` **só repete a recusa**: cita a própria recusa (`declin…`, `reject…`, `refus…`, `recus…`, `rejeit…`, `negou`, `vetou`) ou não diz nada além das palavras do motivo e de palavras vazias. Para isso o motivo chega ao runtime: `resumeAfterDecision` responde `reason` junto com `adapt: true`, e `resume.adapt` o leva; um histórico de antes não o tem e fica só com a primeira regra.
  Outra Tool nessa fase é barrada com um resultado que diz as duas saídas, e a chamada seguinte é obrigatória de novo. A primeira saída aceita encerra o lote: as outras chamadas da mesma resposta do modelo não rodam. Passadas as 3 chamadas sem adaptação, a geração segue como sempre, dentro dos limites do run.
- **A ação recusada sem mudança é barrada.** Durante toda a retomada, a mesma Tool com os mesmos argumentos não chega ao gateway. Os argumentos são comparados como a Tool os receberia (depois de o pi conferi-los com o schema, que descarta, por exemplo, um campo opcional `null`), em JSON de chaves ordenadas, contra os do pedido recusado que o workflow entrega; assim vale também para uma pausa gravada antes deste ADR: o modelo recebe "Not asked for: this is the declined action, unchanged…". É a trava determinística que a PR #1123 deixou como próximo passo.
- **Mora no adapter do pi.** A porta `AgentRuntime` ganha só `resume.adapt` (com os argumentos recusados e o motivo) e o seu significado; como forçar a chamada é detalhe do adapter. O pi 1.1.0 tipa `toolChoice` como `"auto" | "none"`, mas os transportes da OpenAI, do Codex e da Anthropic mandam o valor ao provedor como está; o adapter o acrescenta às opções sem afirmar o tipo (o objeto que nomeia a função passa do mesmo jeito). Uma API fora dessas três não é forçada e volta ao comportamento do texto, com `cannot_follow_reason` aberta desde o início.
- **O texto do ADR-0119 continua.** O motivo segue rotulado como palavras da pessoa, e o texto em volta continua orientando o modelo; agora ele não é a única garantia.

## Alternativas rejeitadas

- **Só o texto (PR #1123):** depende de o modelo obedecer; falhou no staging.
- **Tirar as outras Tools da lista na chamada forçada:** no pi 1.1.0 a lista de Tools é declarada no próprio histórico, e mudá-la a cada chamada invalida o cache do prompt e polui o transcript. Barrar a chamada fora das duas saídas dá o mesmo resultado.
- **Duas saídas iguais desde a primeira chamada (primeira versão deste ADR):** o GPT-6 Luna escolheu a saída de não poder em 4 de 6 recusas com motivo acionável, só repetindo a recusa.
- **Julgar o `blocker` com um modelo:** mais uma chamada, mais custo e outro modelo a obedecer; a regra de palavras é determinística, e a garantia principal é a chamada nomeada.
- **`allowed_tools` da OpenAI para restringir às duas Tools:** não há garantia de que o backend do Codex (assinatura) aceite; `required` é aceito pelos dois transportes.
- **Uma nova geração decidida pelo workflow quando a retomada termina só com texto:** precisaria do mesmo `tool_choice` para não repetir o problema, com mais uma ida e volta ao Temporal e mais uma resposta descartada.

## Consequências

- Uma recusa com motivo custa pelo menos uma chamada a mais ao modelo do que um simples relato, contada nos limites do run.
- O modelo pode pedir de novo com uma mudança que não é a que a pessoa pediu; o novo pedido ainda passa pela aprovação da Room.
- O filtro de "só repete a recusa" é de palavras, não de sentido: pode deixar passar um `blocker` vago que não cite a recusa nem se limite ao motivo, e pode barrar um impedimento real escrito com "declined" ou "rejects". O custo do erro é uma chamada forçada a mais.
- Se o backend do Codex (assinatura) recusar o `tool_choice` que nomeia a função, a chamada falha; a prova no staging confere.
- `cannot_follow_reason` é um nome reservado entre as Tools da retomada; uma Tool de terceiro com o mesmo nome nessa retomada seria sombreada.

## Como é conferido

- `apps/run-worker/src/workflows/approvals.wf.test.ts`: com o runtime real do pi e um modelo fake que só relata a menos que o pedido exija uma Tool, a recusa com motivo leva a um segundo pedido com o argumento corrigido, executado uma vez, e a primeira chamada nomeia a Tool; o mesmo com um modelo fake que prefere `cannot_follow_reason` sempre que pode; sem motivo, nada é exigido e nenhum pedido novo aparece.
- `packages/domain/src/adapters/pi/pi-agent-runtime.adapter.int.test.ts`: a primeira chamada nomeia a Tool recusada; `cannot_follow_reason` é barrada antes dessa tentativa (também duas vezes seguidas) e aberta depois dela, ou desde o início quando a Tool não está na retomada; um `blocker` que só repete a recusa é barrado; aceita, vira a resposta e encerra o lote; um `reply` vazio é recusado; a ação recusada sem mudança (mesmo com um campo que o schema descarta) é barrada e a chamada seguinte é exigida de novo.
- `packages/domain/src/modules/runs/approval-rules.int.test.ts`: a decisão com motivo responde `adapt: true` e o motivo.

## Em linguagem simples

Quando alguém recusa uma ação de um agent e diz por quê, o agent não pode mais só responder "ok, não fiz". Primeiro ele é obrigado a pedir a mesma ação de novo, já com a correção (e a Room aprova de novo). Só se ele insistir na ação igual, ou se ela não estiver mais disponível, pode explicar por que não consegue, e "porque você recusou" não conta como explicação. Pedir exatamente a mesma coisa de novo é bloqueado. Recusar sem dizer o porquê continua encerrando o assunto.
