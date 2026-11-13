# ADR-0117: A avaliação da resposta é privada; a correção só vira evidência quando a pessoa a posta na Room, e a memória automática aparece na conversa com Undo e Edit

Status: proposta (launch pack, decisão do fundador de 2026-11-13)
Data: 2026-11-13
Origem: launch pack inspirado no agentes.chat (só ideias; nada copiado). Relaciona-se com #1006 (Skills a partir de correções), ADR-0116 (memória viva da Room), ADR-0100 (reações) e ADR-0024 (nada é apagado).

## Contexto

O fundador pediu 👍/👎 nas respostas dos agents, com "What was wrong?", "Redo" e "Just note it", contagens na página do agent, e a memória automática visível: um cartão "Memory updated" na Room com Undo e Edit, e uma lista de itens com fonte, validade e ações. O ADR-0116 diz que só mensagem de pessoa na Room sustenta um item, que eventos de memória levam só ids e que não há cartão de confirmação por item; o ADR-0100 diz que a reação não é feedback para o agent.

## Decisão

- **A avaliação não é reação nem evento.** Fica na tabela `reply_rating` do módulo `runs`, uma linha por resposta e pessoa, mudada no lugar; retirar grava `rating = null` (ADR-0024). Só membro ativo da Room avalia (`canRateReply`); a Room não vê avaliações. Contagens por agent, sem pessoa nem Room, só para quem vê o Usage (`canSeeReplyRatings`, Owner e Manager).
- **A correção é texto da pessoa.** Motivo (`wrong_facts`, `missed_context`, `tone`, `other`) e nota (até 500) ficam na linha; nunca em log, telemetria ou evento.
- **"Redo" usa o caminho normal do run.** O servidor posta, como mensagem da própria pessoa, a menção ao mesmo agent com o motivo e a nota (`postMessageAndRequestRuns`); `correction_seq` liga a avaliação à mensagem. Não é a "refeitura" do gate (glossário): no código é `askAgain`.
- **Só a correção postada vira evidência de memória.** O mantenedor da Room (ADR-0116) já lê toda mensagem de pessoa; a mensagem do Redo entra no próximo lote como qualquer outra. "Just note it" fica privado: a Room nunca o viu, então não pode sustentar memória que todos os membros leem. A linha com `correction_seq` é o gancho mínimo que a #1006 lê para propor Skills; a proposta de Skill continua fora deste ADR.
- **O cartão "Memory updated" é aviso, não confirmação.** Cada `memory.admitted` aparece como um cartão compacto que lê o item pela rota da memória (o evento continua só com ids) e não separa um grupo de mensagens da mesma pessoa. Nada pede ação: Undo e Edit são exceções opcionais, coerentes com o ADR-0116.
- **Undo invalida, não apaga.** Forget ganha `reason` (`undo`, `outdated`, `wrong`, `other`) e `note` (até 280), gravados no item com `retracted_by`/`retracted_at`; com motivo, `valid_to` fecha no instante do Undo. O evento continua `memory.retracted` só com id e tipo. Edit é a substituição já existente (nova versão confirmada por quem edita, cadeia linear).

## Alternativas rejeitadas

- **Avaliação como evento da Room:** exporia a avaliação a todos e misturaria com reações (ADR-0100).
- **Nota privada como evidência de memória:** faria a memória da Room afirmar o que os membros nunca leram.
- **Undo apagando o item ou o evento:** contraria ADR-0010 e ADR-0024.

## Consequências

Quem avalia ganha um caminho rápido para pedir de novo; a correção pública fica no histórico. As contagens não dizem onde nem quem. Fica por medir: contagem de recuperações por item (`last_used_at` existe, mas não é gravado) e as contagens no Usage (hoje só na página do agent).

## Como é conferido

`can-rate-reply.unit.test.ts`; `runs/rate-reply.int.test.ts` (privacidade por pessoa, retirada sem apagar, Redo posta e pede run, leitor e mensagem de pessoa recusados, dois workspaces, member sem contagens); `memory/undo-memory.int.test.ts` (validade, quem e por quê, nota fora do evento e do log, dois workspaces); `room-reply-ratings.routes.int.test.ts`, `room-memory.routes.int.test.ts`; `reply-rating.test.tsx`, `room-reply-rating.test.tsx`, `memory-update-card.test.tsx`, `room-memory.test.tsx`, `agent-page.test.tsx`.

## Em linguagem simples

Você pode dar 👍 ou 👎 numa resposta de agent, e só você vê. No 👎, diz o que estava errado: "Just note it" guarda para você; "Redo" pede de novo ao agent, numa mensagem sua na Room, e é essa mensagem que a memória pode usar. Quando a Room lembra algo sozinha, aparece um aviso "Memory updated" com Undo e Edit; desfazer marca o item como encerrado, sem apagar nada.
