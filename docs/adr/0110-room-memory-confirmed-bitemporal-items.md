# ADR-0110: A memória da Room são itens curtos confirmados por uma pessoa, com o público da Room, validade e substituição, e o log só guarda ids

Status: proposta (#983); regras de produto D1, D2, D3, D6 e D10 do épico #982 aceitas pelo fundador em 2026-11-07; memória fora do Qdrant no lançamento, decidida pelo fundador na mesma data
Data: 2026-11-07
Origem: #983, épico #982 (fatias #988, #989 e #990 aplicam), sobre `discovery-room-memory.md` e `research-memory-architecture.md` e `discovery-memory-qdrant.md` (2026-11-07). Usa o ADR-0010, o ADR-0014, o ADR-0024, o ADR-0059 (emendado pelo ADR-0112) e o ADR-0082.

## Contexto

Hoje um run vê só as mensagens recentes da Room que cabem na janela, e nada sobrevive entre runs. O fundador quer que cada Room guarde o que a equipe decidiu, com quem, quando e a mensagem de origem, e que os agents lembrem disso e citem. A preocupação dele guia o desenho: "como armazenar isso de forma escalável, sem subir muito dado poluído e inútil". O log da Room é imutável (ADR-0010) e nenhum dado de produto é apagado do Postgres (ADR-0024), mas a pessoa precisa poder apagar de vez o que foi lembrado. Nenhum produto do mercado faz memória **de equipe** com permissão; a Room já é o escopo de permissão certo (ADR-0082).

## Decisão

- **Dona: a Room (D1).** A memória da Room é da Room, não do agent nem da pessoa. Mora no módulo novo `memory` do domínio (`packages/domain/src/modules/memory`), tabela `memory_item` com `scope = 'room'`, chave estrangeira composta com o workspace. Não existe memória global de agent atravessando Rooms; o que um agent aprende para várias Rooms continua sendo proposta de Skill.
- **Público = o da Room.** Quem lê a Room lê a memória dela, pela mesma regra de `canReadRoom`, inclusive a leitura registrada do Owner (ADR-0031); suspenso, removido ou de fora recebe 404. No run, só os agents ativos na Room a recebem, e só para runs daquela Room. Nenhuma leitura de agent atravessa Rooms; a única leitura fora da Room é a do Metis da pessoa, nas Rooms em que ela é membro ativo (ADR-0112). Room arquivada: memória só de leitura. Conversa pessoal não tem memória da Room (ADR-0111).
- **O que entra.** Quatro tipos: `decision`, `commitment` (com responsável e prazo), `fact` e `open_question`. Um item é uma frase de 15 a 280 caracteres, com justificativa opcional de até 500, e aponta para as mensagens de origem da própria Room (`source_seqs`). `preference` fica fora da Room.
- **Modelo bi-temporal com substituição.** Cada item tem a validade no mundo (`valid_from`, `valid_to`) e no sistema (`recorded_at`, `superseded_at`). O texto nunca é editado no lugar: corrigir é confirmar um item novo com `supersedes_id`, que fecha o anterior na mesma transação (`status = 'superseded'`, `valid_to` = início do novo). A cadeia é linear (índice único parcial em `supersedes_id`): só o item ativo dela é substituído. Estados: `suggested`, `active`, `superseded`, `retracted`, `declined`, `expired`.
- **Nada dura sem uma pessoa (D2).** Item `active` sempre tem `confirmed_by`, uma pessoa (constraint). Dois caminhos: "Mark as decision" numa mensagem, que grava `active` na hora, sem modelo, com quem marcou como quem confirmou; e a tool `propose_memory` do agent, que grava `suggested` e mostra um cartão (Confirm, Edit, Dismiss). Edit confirma outro texto e passa de novo pelos portões de texto. Extração automática em segundo plano fica fora: só pode entrar com precisão ≥ 0,8 na eval, e mesmo assim só sugere, com os mesmos portões.
- **Quem confirma, esquece e apaga (D3).** Confirmar, editar e dispensar: qualquer membro ativo da Room (`canConfirmMemory`). Forget (`retracted`): qualquer membro ativo, visível na linha do tempo; o histórico mostra que o item existiu. Delete permanently: admin da Room ou quem confirmou o item, enquanto membro ativo (`canEraseMemory`). Decidido no módulo `policy`; agent nunca confirma, esquece nem apaga.
- **Portões contra poluição, no servidor.** `proposeMemory` decide, não o prompt; a recusa volta ao modelo como resultado da tool (`not_proposed` com o motivo) e nunca vira cartão:
  - tipo permitido;
  - `decision` e `commitment` citam ao menos uma mensagem de pessoa;
  - fontes não vazias, todas `message.posted` da Room do run, até o `seq` que chamou o run e entre as últimas 200 mensagens;
  - tamanhos acima;
  - confiança ≥ 0,7 (calibrada pela eval);
  - **1 proposta por run**;
  - **3 cartões pendentes por Room** (`pending_limit`);
  - dedupe exato por hash do texto normalizado, garantido por índice único parcial entre `suggested` e `active` (`duplicate`);
  - dedupe por semelhança: a tool tem dois passos (`check`, depois `propose`), o servidor devolve os 3 itens ativos mais parecidos (semelhança léxica no TypeScript), e semelhança ≥ 0,6 sem `supersedes` é recusada (`possible_duplicate`);
  - **teto de 150 itens ativos por Room** (`memory_full`; o painel pede revisão);
  - filtro de dado sensível (`sensitive`: documento, cartão, chave, senha).

  "Mark as decision" passa pelos portões de texto, dedupe, teto e dado sensível; mostra o parecido como "Replace it?".
- **Ciclo de vida, sem job pesado.** Sugestão expira em 7 dias (filtro na leitura e uma varredura diária que só marca). Prazo vencido mostra "Still true?" (Keep, Done, Replace, Forget) e, 14 dias depois sem resposta, sai do índice do prompt. `fact` pede revisão 90 dias depois de confirmado. Item sem uso não é apagado; o uso só ordena o índice.
- **Eventos só com ids.** Os eventos `memory.*` (proposto, confirmado, dispensado, substituído, retirado, apagado) entram por `appendEvent` e levam só ids, o tipo do item, quem agiu e os `seq` de origem, nunca a frase nem a justificativa. O texto mora em `memory_item`. Motivo: o log é imutável (ADR-0010, trigger que recusa alterar); com o texto no evento, apagar de vez seria impossível. O padrão do `creation.proposed`, que leva o conteúdo no payload (ADR-0098), não é copiado aqui.
- **Delete permanently é `UPDATE` (ADR-0024).** Esvazia `statement`, `rationale` e o hash e marca `content_erased_at` em **toda a cadeia** (as versões substituídas falam do mesmo assunto). O resumo da Room que continha o item é refeito sem ele e os resumos guardados com conteúdo são esvaziados (ADR-0113). Se o item foi promovido, o painel avisa e oferece pedir a quem cuida a remoção do documento (ADR-0113, #955).
- **Limite: a mensagem de origem não se apaga.** Delete permanently cobre as cópias derivadas (item, cadeia, resumo, pedido de promoção), não a mensagem da Room que a originou. Apagar mensagem de Room por LGPD fica fora deste ADR e pede ADR próprio; a única exceção ao ADR-0010 continua sendo a conversa pessoal apagada (ADR-0086).
- **Desligar (D6).** `memory_mode` na agent version: `off` (não lê nem propõe), `read` (lê, não propõe) ou `propose` (padrão); mudar grava versão nova, como as Tools. Um admin da Room liga e desliga a memória da Room; desligada, nenhum agent a lê nem propõe, "Mark as decision" some, e os itens ficam como estão, só de leitura no painel. O resumo da Room continua com a memória desligada.
- **Leitura no run.** Um índice curto dos itens ativos (até 1,5 mil tokens, numa posição estável do prompt, amiga do cache) e a tool `recall_memory`. A resposta cita o item por uma ref do servidor, conferida no post como as outras citações. A origem no contexto é `room_memory` (ADR-0112). O item que veio de resposta de agent guarda as Collections de origem (`origin_collection_ids`), herdadas do run.
- **Memória fora do Qdrant no lançamento (fundador, 2026-11-07, `discovery-memory-qdrant.md`).**
  - **No lançamento, só Postgres e TypeScript:** nada em `rust/` e nenhuma dependência nova. O dedupe usa o hash normalizado único no banco e a semelhança de Jaccard ou de trigramas, calculada no TypeScript sobre no máximo 150 itens. O histórico da Room (`search_room_history`) e `memory_item` são buscados pelo texto no Postgres. Se o p95 passar de 200 ms numa Room com 50 mil mensagens, entra um índice GIN, que é mudança de schema.
  - **Gatilho para rever:** as categorias de paráfrase ou de multi-sessão abaixo de 80% na suíte de evals (#985).
  - **Caminho de volta:**
    - uma collection `memory` só, no Core, dono dos vetores (ADR-0012, ADR-0042);
    - `workspace_id` como partição da collection, pela opção `is_tenant` do Qdrant, e `room_id` indexado; <!-- glossary-ignore: is_tenant is the Qdrant option name -->
    - um tipo de filtro em Rust que não existe sem uma Room;
    - busca densa e BM25 fundidas por RRF;
    - sincronizada por uma activity do Temporal;
    - o Delete permanently também remove os pontos.

    Toca `rust/` e pede a aprovação do fundador nessa hora.
  - **Nunca `pgvector`:** a imagem do nosso Postgres não traz a extensão.
  - **Nenhum Qdrant** para extração em segundo plano, ligação de entidades ou resumos de Collection. O resumo de uma Collection, quando existir, entra como documento pelo caminho que já existe (`/v1/documents` do Core).
- **Observabilidade (ADR-0014).** Sem texto, nome de Room, Collection ou pessoa, e sem `room_id` como atributo de métrica. Métricas:
  - `agora.memory.proposal` (`outcome`, `reason`, `kind`, `source`);
  - `agora.memory.decision` (`confirmed`, `edited`, `dismissed`, `expired`; a taxa de aceite tem meta ≥ 0,6);
  - `agora.memory.active` (histograma por escopo);
  - `agora.memory.index.tokens`;
  - `agora.memory.cited`;
  - `agora.memory.recall`;
  - `agora.memory.lifecycle` (`superseded`, `retracted`, `erased`, `still_true_kept`, `still_true_done`; a taxa de esquecimento acima de 15% ao mês indica memória ruim entrando).

## Alternativas rejeitadas

- **Memória do agent, atravessando as Rooms em que ele está:** levaria o que uma Room decidiu a outra com outro público, contra o ADR-0082; o fundador decidiu pela Room (D1).
- **Gravar sozinho e deixar desfazer, ou extrair tudo em segundo plano:** enche a Room de itens que ninguém confirmou; o mercado recuou disso (o Cursor tirou o Memories automático). Fica atrás da eval.
- **O texto no payload do evento, como o `creation.proposed`:** tornaria a exclusão real impossível sem violar o ADR-0010.
- **Editar o texto do item no lugar:** perde quando cada versão valeu e quem a confirmou; a pergunta "o que valia em 3 de novembro?" fica sem resposta.
- **Grafo de entidades ou banco de memória de terceiros (Zep, Mem0):** caro para construir e manter; para o Ágora vale só o modelo bi-temporal com substituição, que cabe numa tabela.
- **Memória no Qdrant já no lançamento:** seria uma segunda cópia do conteúdo da Room em outro serviço, que precisa morrer junto com a fonte. Acopla ao `rust/` antes de a eval mostrar ganho, e com até 150 itens por Room a busca no Postgres basta.
- **`pgvector`:** a imagem `postgres:18.6-alpine` não traz a extensão, e o template padrão do Railway não a acrescenta. Usá-lo seria trocar o serviço de banco, uma dependência nova, e duplicaria o dono dos vetores.
- **Apagar a linha no Delete permanently:** viola o ADR-0024 e perde o registro de que o item existiu.

## Consequências

- Mais fácil: perguntar ao agent o que foi decidido há 400 mensagens; ver quem decidiu, quando, e o que foi substituído; apagar de vez o que foi lembrado.
- Mais difícil: cada confirmação toma a trava da Room (`appendEvent`), com volume baixo; o painel precisa mostrar histórico de cadeia e itens esvaziados.
- Novo no schema e nos contratos (fatias #988, #989, #990): `memory_item`, os tipos de evento `memory.*` no `room_event_type_check` e em `packages/contracts`, `memory_mode` na agent version e a chave da Room.
- Proibido: item `active` sem pessoa; texto em evento, log, span ou métrica; ler a memória de uma Room fora dela, salvo o ADR-0112; `DELETE` em `memory_item`.
- Armazenamento estimado: de 0,2 a 0,25 MB por Room ativa por mês, cerca de 6% do próprio log.

## Como é conferido

Ainda não está no código. A #988 traz `memory_item`, "Mark as decision", o painel, Forget e Delete permanently, com teste de integração com dois workspaces e duas Rooms (o item da Room A nunca aparece na B) e o teste de que o evento não leva a frase. A #989 traz `propose_memory`, o cartão e cada portão, com um teste por recusa. A #990 traz `recall_memory`, o índice e a citação. A eval noturna (#985) tem os canários entre Rooms, entre workspaces e de item esquecido ou apagado, que bloqueiam a release com uma falha.

## Quando rever

Taxa de aceite abaixo de 0,4 por duas semanas; taxa de esquecimento acima de 15% ao mês; Rooms batendo no teto de 150; paráfrase ou multi-sessão abaixo de 80% na eval (aciona a collection `memory` no Core, com aprovação do fundador); ou o fundador pedir apagar mensagem de Room.

## Em linguagem simples

Cada Room passa a ter um caderno de decisões, combinados, fatos e perguntas abertas. Só entra no caderno o que uma pessoa confirmou: ela marca uma mensagem como decisão, ou o agent sugere e alguém da Room aceita. O caderno tem limite de tamanho, recusa repetição e substitui o que mudou em vez de acumular, guardando o histórico. Só quem está na Room o lê, e os agents de outras Rooms nunca o veem. Qualquer membro pode tirar um item; o admin, ou quem confirmou, pode apagá-lo de vez. A mensagem original da conversa continua lá.
