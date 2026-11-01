# ADR-0060: O post confere cada citação contra os recortes vigentes da Room (G4), refaz a resposta que cita fora deles, e cada decisão do gate vai ao `audit_entry`

Status: proposta; emendada (ADR-0082: as citações são conferidas contra as Collections do agent na Room)
Data: 2026-10-24
Origem: #308. Aplica o épico #3 ("Decisões já tomadas (2026-10-23)": P2, E9 e E10). Emenda o ADR-0031, o ADR-0048 e o ADR-0056.

## Contexto

Pelo ADR-0048, o post descartava só a marca de uma ref que o run não recebeu; o resto das citações entrava como veio. O G5 (ADR-0056) compara a versão das permissões, mas a versão só muda no vínculo e no desvínculo de Collection (ADR-0053): tirar um item de uma Collection vinculada não a move. Uma resposta gerada com um trecho de uma página que o Owner tirou da Collection depois da busca passava pelo G5 e era postada para pessoas que talvez não leiam a página. O passo 6 da Demonstração do épico #3 pede as respostas conferidas e as retidas no log de auditoria, e o painel (#311) lê as decisões de lá.

## Decisão

- **`checkBeforePost` decide com os fatos.** A função pura recebe o run, a resposta (com a versão da geração) e os fatos da Room lidos sob a trava: a versão vigente e quantos documentos citados ficaram fora dos recortes. Devolve `release`, `redo` com o motivo (`permissions_changed` ou `citation_outside_room`) ou `hold`. A versão mudada vem primeiro: as citações foram conferidas contra recortes de outra versão. Um run de antes da #305, que não guarda versão e cujo workflow não refaz, tem a resposta segurada (`hold`, outcome `held`) quando cita fora.
- **Recortes vigentes sob a trava da Room.** No `authorize` do `appendEvent`, depois do G5, o post trava em `FOR SHARE` as Collections vinculadas à Room (`holdRoomCollections`, depois da linha da Room, na ordem do ADR-0026) e lê os itens ativos delas. A mudança dos itens de uma Collection trava a linha dela em `FOR UPDATE` antes de gravar (`holdCollectionForChange`), então os dois se revezam: o post lê os itens como a mudança os deixou, ou a mudança espera o post.
- **Cada citação conferida pelo data source e pelos parents.** O documento citado está dentro se um item da Room é o data source inteiro dele, ou um nó de que ele descende, ele mesmo incluído: a mesma conta do G2 (`collectionsCovering`). Para isso a fonte (`RetrievedSource`) guarda os `parents` que o Core devolveu na busca (ADR-0059), que viajam no histórico do workflow até o post, como os `collectionIds`. Uma fonte sem `parents` (gerada antes da #308) só é coberta por um data source inteiro; recortada por nó, fica fora e a resposta é refeita (falha fechada). Os `parents` não entram na citação do `message.posted`. Só se conferem as fontes que a resposta marca.
- **Refeitura no mesmo orçamento.** A citação fora é refeita como a mudança de versão: nada é gravado, o run continua `working` e o workflow gera de novo, até `RUN_PERMISSIONS_MAX_REDOS` vezes no total (as duas causas somam). Esgotado, o run termina `failed` com o outcome novo `held_by_gate` se a última recusa foi uma citação fora, ou `permissions_changed` se foi a versão; a Room mostra a linha que já existe, "couldn't respond", com Try again (ADR-0040), sem o motivo. O texto parcial de um run cancelado que cita fora não é postado: termina `cancelled` com `nothing_posted`.
- **Decisões no `audit_entry` (E10).** Três tipos novos, com `room_id`, `run_id` e, como ator, quem pediu o run, como os do Output Checker (ADR-0057). Só ids, um número e um código; nunca texto.
  - `gate.released`: na transação do post, junto do `message.posted` e da mudança do run. Também o parcial postado de um run cancelado.
  - `gate.redone`: com `reason` e `redo_count`, o número da refeitura, a partir de 1. É gravado quando a geração refeita começa, pela activity nova `beginRedoneGeneration`, e não na recusa do post: a recusa não grava nada (o `authorize` desfaz a transação, ADR-0056), e só vira refeitura se ainda houver refeituras; a última vira `gate.held`. Assim também entra a refeitura vista antes de uma tool, que não passa pelo post.
  - `gate.held`: com `reason`, na transação do fim do run (`changeRunState`), quando as refeituras se esgotam, quando o parcial de um run cancelado é recusado, e no `hold` de um run de antes da #305.
  - Coluna nova `redo_count` (anulável, só `gate.redone` a tem). A constraint `audit_entry_gate_check` diz o que cada tipo leva, e a `audit_entry_output_check_check` passa a aceitar `run_id` e `reason` nos tipos do gate. Um índice único parcial deixa no máximo um `gate.released` ou `gate.held` por run, e outro um `gate.redone` por número: a activity repetida depois do commit não grava de novo. A trigger do ADR-0031 continua recusando `UPDATE` e `DELETE` em todos os tipos. Migration `0030_gate_audit`.
- **Workflow com `patched("citation-gate-308")`.** O post dos runs novos é a activity `postGatedReplyV3`, que diz o motivo da recusa (`{ redo: "permissions_changed" | "citation_outside_room" }`); o `postGatedReplyV2` e o `postGatedReply` ficam com o formato de antes e leem a recusa do G4 como `permissions_changed`, para os runs abertos de antes do deploy. A geração refeita começa por `beginRedoneGeneration(request, { count, reason })`. O marcador só é gravado no primeiro post ou na primeira refeitura: um run que termina antes (limite, recusa do modelo, cancelamento) guarda o histórico que tinha. Os históricos que passam pelo post ficam em `histories/before-308/` e continuam repetindo. O `endRun` recebe o outcome novo como mais um valor do mesmo argumento.
- **Observabilidade (ADR-0014).** O contador `agora.gate.decision.count` ganha a decisão `held` e o atributo `agora.gate.reason` nas decisões `redone` e `held`; o span do post e o do fim do run levam os mesmos atributos, que a barreira de saída só deixa sair como código. Linhas de log: "run redone after a citation outside the Room" (ids e a contagem de citações fora) e "reply held by the gate" (ids e o motivo). Nunca o texto nem o que ele cita.

## Alternativas rejeitadas

- **Conferir só os `collectionIds` que o G2 gravou na fonte:** eles dizem as Collections que cobriam o trecho na busca. Tirar o item não muda a Collection, e a fonte continuaria "dentro".
- **Mover a versão das permissões a cada mudança de itens:** toda Room com a Collection refaria os runs em curso por um item que talvez nenhum deles cite, e a versão deixaria de ser decidida pelo admin da Room (ADR-0053).
- **Ler os recortes sem travar as Collections:** uma mudança de itens em andamento, confirmada entre a leitura e o commit do post, deixaria entrar a citação da página que acabou de sair (o teste de concorrência com a mudança na fila reproduz).
- **Gravar `gate.redone` na recusa do post, numa transação à parte:** a última recusa, que não é refeita, apareceria como refeitura, e a refeitura vista antes de uma tool ficaria de fora; e a activity repetida gravaria duas vezes sem um número que a identificasse.
- **Contar as refeituras pelo número de entradas, sem `redo_count`:** sem uma chave, a entrada repetida por uma nova tentativa da activity não seria reconhecida.
- **Mudar o retorno do `postGatedReplyV2`:** um workflow de antes, repetindo, receberia um motivo que não conhece; uma activity nova deixa cada formato com quem o agenda.
- **Segurar a resposta (`held`) na primeira citação fora:** P2 pede refazer; o modelo, com os recortes novos, costuma achar outra fonte ou dizer que não há.

## Consequências

- Mais fácil: o painel (#311) lê "Released", "Redone ×n" e "Held" do `audit_entry` pelo `run_id`, sem rota nova (E12); o motivo fica no registro.
- Mais difícil: o post faz mais uma leitura (as Collections da Room e os itens delas) quando a resposta cita algo, e espera uma mudança de itens em andamento numa Collection da Room. O workflow do run tem quatro versões vivas até não haver run aberto das antigas.
- Uma fonte sem `parents`, levada por um post agendado antes do deploy, é refeita mesmo dentro de um recorte por nó: o custo é uma geração a mais, uma vez.
- Proibido: postar uma resposta sem conferir as citações sob a trava; gravar uma decisão do gate com texto; apagar ou alterar uma entrada do gate.

## Como é conferido

- `packages/domain/src/modules/runs/check-before-post.unit.test.ts`: a decisão por tabela, inclusive a citação fora com a versão mudada e o run de antes da #305.
- `packages/domain/src/modules/runs/citation-gate.int.test.ts`: a citação de uma página tirada da Collection depois da busca não é postada (o teste que falhou primeiro); a resposta com tudo dentro é postada, por um recorte por nó (pega a fonte que perdeu os `parents`); o post na fila atrás de uma mudança de itens lê os itens que ela deixou; o parcial de um run cancelado não é postado e grava `gate.held`; `gate.released` uma vez e sem texto (palavra-canário); `gate.redone` por número e motivo, e o esgotamento com `held_by_gate` e `gate.held`; `UPDATE` e `DELETE` recusados nos tipos novos; outro workspace não lê as entradas.
- `apps/run-worker/src/workflows/citation-gate.wf.test.ts`, na montagem real (workflow, activities e domínio): a página tirada durante a geração refaz e posta a nova, com `gate.redone` e `gate.released`; a citação fora a cada post esgota com `held_by_gate`, a linha da Room e `gate.held`; as refeituras por mudança de versão, antes da tool e no post, gravam o motivo.
- `apps/run-worker/src/activities/post-reply.int.test.ts`: o `postGatedReplyV2` lê a recusa do G4 como `permissions_changed`; o `postGatedReplyV3` diz `citation_outside_room`.
- `apps/run-worker/src/workflows/replay.wf.test.ts`: os históricos de antes da #308 e o novo `agent-run-citation-held` repetem; sem o `patched()`, os de antes falham.
- `packages/telemetry/src/gate-metrics.unit.test.ts` e `safe-span-exporter.unit.test.ts`: o contador por decisão e motivo, e o motivo saindo só como código.
- `packages/domain/src/modules/runs/only-check-before-post.unit.test.ts`: só o `postRunReply` grava como agent, e chama o `checkBeforePost` antes.

## Quando rever

Quando o classificador sair da sombra e passar a segurar respostas (P3); se `held_by_gate` aparecer com frequência no painel, o que aponta para Collections mudando no meio dos runs; ou quando as outras tools de retrieval (`list`, `find`, `cat`, `include`) entrarem, para conferir as citações delas pelo mesmo caminho.

## Em linguagem simples

Antes de postar, o Ágora confere cada documento que a resposta do agent cita: ele ainda está numa Collection da Room? Se o Owner tirou a página da Collection enquanto o agent escrevia, a resposta não aparece; o agent escreve de novo, e a Room continua vendo "Atlas is writing…". Se mesmo depois de duas tentativas a resposta continuar citando o que a Room não vê, ela não é postada, e a Room mostra "Atlas couldn't respond". Cada uma dessas decisões (postada, refeita e por quê, retida) fica anotada no log de auditoria, só com os ids, nunca com o texto, para o painel dos Owners.
