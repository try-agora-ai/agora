# ADR-0113: O resumo da Room é derivado, limitado e refeito do log; a decisão confirmada vai à Collection que a pessoa escolhe, com prévia de impacto, bloqueio por proveniência e aprovação de quem cuida

Status: proposta (#983); resumo e propagação da Room emendados pelo ADR-0116; texto histórico preservado
Data: 2026-11-07
Origem: #983, épico #982 (as fatias #987 e #993 aplicam), sobre `discovery-room-memory.md` (2026-11-07). Usa o ADR-0024, o ADR-0059, o ADR-0101 (pasta da Collection, #911; remoção, #955), o ADR-0104 e o ADR-0110.

## Contexto

O run vê só as mensagens que cabem na janela, e o que ficou para trás some. Um resumo contínuo resolve, mas é mais uma chamada de modelo sobre o conteúdo da Room e pode derivar ("context poisoning") ou crescer sem fim. Do outro lado, decisões que importam além da Room devem virar conhecimento da empresa, que no Ágora são as Collections (ADR-0101). O fundador decidiu que a pessoa escolhe a Collection de destino, vê quem passa a ler, e quem cuida aprova (D4).

## Decisão

### Resumo da Room

- **Derivado, limitado, refazível.** Tabela `room_summary` no módulo `memory`: a faixa de `seq` coberta, as seções, os tokens e o modelo. Seções fixas: Goal, Decisions (com `seq`), Commitments and owners, Open questions, Unconfirmed, Changes. Teto de 2 mil tokens (`maxOutputTokens` e validação; passou, pede mais curto; falhou, fica o anterior). A entrada é determinística (faixa do log e itens ativos da memória), então o resumo é refeito do zero a qualquer momento; um admin da Room tem "Rebuild".
- **Mais uma chamada de modelo sobre a Room, fora do caminho crítico.** Uma activity do Run Worker faz o resumo quando a parte não resumida passa de 8 mil tokens ou de 60 mensagens novas, no máximo uma vez a cada 30 minutos por Room (workflow com id determinístico por Room). Usa o modelo do workspace, pelos mesmos provedores e termos do run; o conteúdo não vai a log, span nem métrica.
- **Contra a deriva.** Incremental (resumo anterior + mensagens novas + itens ativos), refeito do zero a cada 10 incrementos e sempre que um item é retirado ou apagado.
- **Retenção.** Ficam com conteúdo o atual e os 3 anteriores; os mais velhos são esvaziados por `UPDATE` (`sections` nulo, `content_erased_at`), como pede o ADR-0024. O tamanho por Room fica constante. O Delete permanently de um item (ADR-0110) esvazia os guardados e refaz o atual.
- **Fronteira.** O resumo é visível aos membros, marcado como gerado, e nunca vira item de memória sem uma pessoa confirmar; o que está em Unconfirmed não entra no índice. No contexto, entra com a origem `room` e o id da Room do run (ADR-0112). Vale com a memória da Room desligada (D6) e só para `kind = 'room'`. Não é embeddado.

### Promoção para uma Collection

- **O que se promove.** Só item `decision`, `active`, sem conteúdo apagado.
- **Quem propõe e para onde (D4).** Um membro ativo da Room escolhe, entre as Collections que ele lê, a de destino. Não há Collection "Decisions" fixa criada por padrão (D5).
- **Prévia de impacto, no padrão do ADR-0104.** A prévia mostra quem passa a ler: "everyone in the workspace" na aberta, "the 14 people with access" na restrita. Nomeia Rooms e pessoas só como o ADR-0104 faz. Mostra o texto exato do documento e até 3 documentos parecidos da Collection de destino, pela busca do Core filtrada nela ("Possible duplicates"), sem bloquear. A prévia não trava nada; a escrita reconfere tudo sob as travas.
- **Bloqueio por proveniência.** Se o item (ou outro da cadeia) tem uma Collection de origem restrita C (`origin_collection_ids`, ADR-0110) e algum leitor do destino não lê C, a promoção é recusada com `promotion_would_widen_access`; destino aberto com origem restrita é sempre recusado. A conferência repete sob as travas na aprovação. O público da Room não bloqueia: levar uma decisão da Room à empresa é a escolha explícita de quem promove, feita com a prévia.
- **Aprovação de quem cuida.** `memory_promotion` fica `pending` até quem cuida da Collection (`canMaintainCollection`, que inclui o Owner) aceitar, editar o texto ou recusar; expira em 14 dias. Aceita, o sistema grava o documento pela pasta da Collection (`uploadCollectionFile`, #911) **como quem aprovou**, e o caminho normal da Collection o indexa no Core; quem tem a Collection passa a achá-lo e citá-lo. A decisão de quem cuida vai ao `audit_entry`, só com ids. A fatia #993 define o evento da Room da promoção, só com ids.
- **Um por destino.** Uma promoção pendente ou aceita por (cadeia, Collection), por índice único parcial. Promover de novo a mesma cadeia vira "Propose update".
- **Substituição propagada, nunca automática.** Substituir na Room um item promovido oferece "Propose update", que gera um documento novo com `Supersedes:` e pede a quem cuida remover o antigo (#955). Apagar de vez o item promovido não apaga o documento, que agora é conteúdo da Collection: o painel avisa e oferece pedir a remoção a quem cuida.
- **Modelo do documento (ADR leve, Markdown):**

  ```
  # <the decision in one line>
  Status: Accepted · Date: <valid_from> · Decided by: <people> · Approved by: <maintainer>
  Supersedes: <previous document title, when there is one>
  ## Context      (up to 600 characters, from the rationale)
  ## Decision     (the statement)
  ## Consequences (optional, written by the maintainer)
  Source: Room "<name>", <date> (the link returns 404 to whoever is not in the Room)
  ```

- **Observabilidade (ADR-0014).** Sem texto nem nomes:
  - `agora.memory.summary.tokens` (com `rebuilt`), `agora.memory.summary.duration` e o custo;
  - `agora.memory.promotion` (`proposed`, `accepted`, `declined`, `expired`, `blocked_widen_access`, e a faixa de parecidos);
  - `agora.run.context.cut`.

## Alternativas rejeitadas

- **Resumo sem teto, acumulado:** cresce com a Room e deriva; erro de uma passada vira fato nas seguintes.
- **Resumo como memória:** daria status de decisão ao que nenhuma pessoa confirmou.
- **Embeddar o resumo:** ele vai inteiro no prompt da própria Room; vetor não acrescenta nada.
- **Collection "Decisions" fixa por padrão (D5):** com a escolha do destino, seria uma Collection a mais, sem quem cuide, e o público dela não seria o certo para cada decisão.
- **Promover sem aprovação de quem cuida:** quem cuida responde pelo conteúdo da Collection (ADR-0101), e a Collection é a fonte da verdade da empresa.
- **Promover só avisando que o público cresce, sem bloquear por proveniência:** um trecho de Collection restrita sairia para leitores que não a leem, pela porta da Room.
- **Gravar o documento direto no Core:** furaria o caminho que a pasta da Collection já tem (#911), com permissão, indexação e remoção (#955), e tocaria `rust/`.

## Consequências

- Mais fácil: a Room longa continua respondível; a decisão chega a agents de outras Rooms que têm a Collection, com fonte e aprovação.
- Mais difícil: uma chamada de modelo a mais por Room ativa, limitada pelo gatilho e pelo intervalo (estimada em menos de US$ 0,50 por Room ativa por mês com modelo pequeno); quem cuida ganha uma fila de pedidos.
- Novo no schema e nos contratos: `room_summary` (#987) e `memory_promotion` (#993).
- Proibido: resumo com conteúdo fora da Room ou de item apagado; promoção sem a reconferência sob as travas; sobrescrever documento promovido sem quem cuida.

## Como é conferido

Ainda não está no código. A #987 traz o resumo, com testes do teto, da refeitura e do resumo refeito sem o item apagado. A #993 traz a promoção, com testes de integração: a recusa `promotion_would_widen_access` (origem restrita e destino aberto), a reconferência quando o público muda entre a prévia e a aprovação, o upload como quem aprovou, a promoção repetida e dois workspaces. A eval noturna (#985) mede o recall das decisões no resumo (≥ 0,9, teto em 100% dos casos) e tem o canário de promoção.

## Quando rever

Se a janela por modelo (#984) passar de 48 mil tokens nos modelos grandes e a eval não mostrar ganho do resumo; se o custo do resumo passar do estimado; se as promoções expirarem sem resposta de quem cuida com frequência; ou se a eval pedir resumos globais das Collections.

## Em linguagem simples

O Ágora mantém um resumo curto de cada Room, refeito de tempos em tempos a partir da própria conversa, para o agent não esquecer o começo de uma conversa longa. O resumo tem tamanho máximo e nunca vira decisão sozinho. Quando uma decisão da Room importa para a empresa, quem está na Room escolhe para qual Collection ela vai, vê antes quem passará a ler e quem cuida da Collection aprova. Se a decisão veio de um documento que nem todos podem ler, o Ágora recusa a promoção para não abrir o que era restrito.
