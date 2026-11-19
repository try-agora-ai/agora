# ADR-0136: Depois de uma recusa com motivo, o runtime exige do modelo uma chamada de Tool: a mesma ação mudada (novo pedido de aprovação) ou o porquê de não poder, que vira a resposta; a ação recusada sem mudança é barrada

Status: proposta
Data: 2026-11-19
Origem: #1113, reaberta. Emenda o ADR-0119 (o motivo da recusa chega ao run) e se apoia no ADR-0069 (a escrita pausa a geração e retoma depois da decisão).

## Contexto

O cartão de aprovação promete "Why? (optional) {agent} reads this and adapts." Desde o ADR-0119, o motivo chega ao modelo no lugar do resultado da ação, e a PR #1123 reescreveu o texto em volta dele para dizer ao modelo que peça de novo com a mudança ou diga por que não pode. No staging, com o GPT-6 Luna, isso funcionou em 2 de 2 tentativas em 2026-11-18 e em 0 de 2 em 2026-11-19: o modelo às vezes só relatava a recusa. Um texto depende de o modelo obedecer; a promessa do cartão precisa valer sem isso.

## Decisão

- **A retomada sabe que precisa se adaptar.** `resumeAfterDecision` responde `adapt: true` só para a recusa **com motivo** de um pedido de Tool. Recusa sem motivo, pedido expirado, pedido de conta (ADR-0078) e aprovação não mudam. O workflow do run passa ao `resume` da geração seguinte `adapt: { arguments }`, os argumentos do pedido recusado como a Tool os recebeu (os do cartão); um histórico de antes não tem o campo no resultado gravado e segue como era, sem patch.
- **O provedor não deixa o modelo responder só com texto.** Com `adapt`, cada chamada ao modelo da retomada, até 3, vai com `tool_choice` obrigatório (`required` na OpenAI e no Codex, `any` na Anthropic), até o modelo se adaptar. Nessas chamadas, só duas saídas são aceitas:
  1. **a mesma Tool com outros argumentos**, que pausa a geração e abre um novo pedido de aprovação no mesmo run, como qualquer escrita (ADR-0069);
  2. **`cannot_follow_reason({ reply })`**, uma Tool do próprio runtime, oferecida só nessa retomada: o `reply` é a resposta postada na Room, e a geração termina sem novo pedido. Um `reply` vazio não conta como adaptação.
  Outra Tool nessa fase é barrada com um resultado que diz as duas saídas, e a chamada seguinte é obrigatória de novo. A primeira saída aceita encerra o lote: as outras chamadas da mesma resposta do modelo não rodam. Passadas as 3 chamadas sem adaptação, a geração segue como sempre, dentro dos limites do run.
- **A ação recusada sem mudança é barrada.** Durante toda a retomada, a mesma Tool com os mesmos argumentos não chega ao gateway. Os argumentos são comparados como a Tool os receberia (depois de o pi conferi-los com o schema, que descarta, por exemplo, um campo opcional `null`), em JSON de chaves ordenadas, contra os do pedido recusado que o workflow entrega; assim vale também para uma pausa gravada antes deste ADR: o modelo recebe "Not asked for: this is the declined action, unchanged…". É a trava determinística que a PR #1123 deixou como próximo passo.
- **Mora no adapter do pi.** A porta `AgentRuntime` ganha só `resume.adapt` (com os argumentos recusados) e o seu significado; como forçar a chamada é detalhe do adapter. O pi 1.1.0 tipa `toolChoice` como `"auto" | "none"`, mas os transportes da OpenAI, do Codex e da Anthropic mandam o valor ao provedor como está; o adapter o acrescenta às opções sem afirmar o tipo. Uma API fora dessas três não é forçada e volta ao comportamento do texto.
- **O texto do ADR-0119 continua.** O motivo segue rotulado como palavras da pessoa, e o texto em volta continua orientando o modelo; agora ele não é a única garantia.

## Alternativas rejeitadas

- **Só o texto (PR #1123):** depende de o modelo obedecer; falhou no staging.
- **Tirar as outras Tools da lista na chamada forçada:** no pi 1.1.0 a lista de Tools é declarada no próprio histórico, e mudá-la a cada chamada invalida o cache do prompt e polui o transcript. Barrar a chamada fora das duas saídas dá o mesmo resultado.
- **`allowed_tools` da OpenAI para restringir às duas Tools:** não há garantia de que o backend do Codex (assinatura) aceite; `required` é aceito pelos dois transportes.
- **Uma nova geração decidida pelo workflow quando a retomada termina só com texto:** precisaria do mesmo `tool_choice` para não repetir o problema, com mais uma ida e volta ao Temporal e mais uma resposta descartada.

## Consequências

- Uma recusa com motivo custa pelo menos uma chamada a mais ao modelo do que um simples relato, contada nos limites do run.
- O modelo pode pedir de novo com uma mudança que não é a que a pessoa pediu; o novo pedido ainda passa pela aprovação da Room.
- `cannot_follow_reason` é um nome reservado entre as Tools da retomada; uma Tool de terceiro com o mesmo nome nessa retomada seria sombreada.

## Como é conferido

- `apps/run-worker/src/workflows/approvals.wf.test.ts`: com o runtime real do pi e um modelo fake que só relata a menos que o pedido exija uma Tool, a recusa com motivo leva a um segundo pedido com o argumento corrigido, executado uma vez; sem motivo, nada é exigido e nenhum pedido novo aparece.
- `packages/domain/src/adapters/pi/pi-agent-runtime.adapter.int.test.ts`: `cannot_follow_reason` vira a resposta e encerra o lote; um `reply` vazio é recusado; a ação recusada sem mudança (mesmo com um campo que o schema descarta) é barrada e a chamada seguinte é exigida de novo.
- `packages/domain/src/modules/runs/approval-rules.int.test.ts`: a decisão com motivo responde `adapt: true`.

## Em linguagem simples

Quando alguém recusa uma ação de um agent e diz por quê, o agent não pode mais só responder "ok, não fiz". Ele é obrigado a fazer uma de duas coisas: pedir a ação de novo, já com a correção (e a Room aprova de novo), ou explicar por que não consegue. Pedir exatamente a mesma coisa de novo é bloqueado. Recusar sem dizer o porquê continua encerrando o assunto.
