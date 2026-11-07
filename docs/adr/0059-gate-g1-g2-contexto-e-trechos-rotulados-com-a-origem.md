# ADR-0059: O contexto do run e os trechos da busca são rotulados com a origem (G1 e G2), o que não tem origem compatível não chega ao modelo, e as Collections de origem ficam no run

Status: proposta; emendada (ADR-0064: o escopo lido no mesmo instantâneo inclui as Tools da agent version que valem na Room, e o resultado de uma operação volta rotulado com a origem `tool`; ADR-0068: o quadro de atividade é uma seção do contexto de origem `room`, e a resposta esperada por `wait_for_run` volta rotulada com a Room; ADR-0082: o escopo da busca é o do agent na Room; ADR-0112: as origens `room_memory` e `personal_memory`, e o Metis lendo as decisões das Rooms em que a pessoa é membro ativo)
Data: 2026-10-24
Origem: #307. Aplica o épico #3 ("Decisões já tomadas (2026-10-23)": E8). Emenda o ADR-0048 e completa o ADR-0056.

## Contexto

Pelo ADR-0048, a busca do agent manda ao Core o filtro das Collections da Room, e o índice só devolve o que está dentro dele. A garantia inteira estava num lugar só: um defeito no filtro do Core, ou um trecho de outra Collection devolvido por engano, chegaria ao modelo e, pela citação, à Room. O passo 4 da Demonstração do épico #3 pede que um agent chamado numa Room restrita, por um Owner que lê tudo, responda só com o que a Room pode ver, e a #3 pede a defesa em profundidade do modelo: o contexto e os resultados de tools rotulados com a origem (G1 e G2), e o que não tiver origem compatível fora do modelo.

O Core devolvia de cada trecho os títulos dos ancestrais (`path`, #319), mas não os ids. Sem eles, não dá para saber qual Collection recortada por nó cobre o trecho: o rótulo precisa da mesma conta do recorte (`descends_from` contra `parents`, ADR-0042).

## Decisão

- **G1: o contexto rotulado.** `buildRunContext` monta itens com origem: a seção de contexto e cada mensagem levam `room` com o id da Room (a mensagem, o `room_id` da própria linha do log, que `listMessagesUpTo` passa a devolver), e as instruções levam `agent_version` com o id da linha da versão. `checkRunContext` confere todos antes de juntar o prompt: um item de outra Room ou de outra versão lança erro, que derruba a montagem e a activity (falha fechada). O erro diz só o tipo da origem, nunca o item.
- **G2: os trechos rotulados.** O Tool Gateway lê numa só transação `repeatable read` a versão das permissões e os itens das Collections da Room, cada um com a sua Collection (`readRoomSearchScope`). Compara a versão com a da geração (ADR-0056) e só então busca, com exatamente esses itens: não há janela entre a conferência e a busca. Cada trecho devolvido é rotulado com as Collections que o cobrem (`collectionsCovering`: o data source inteiro, ou um nó de que o documento descende, ele mesmo incluído, a mesma conta do recorte). Um trecho que nenhuma cobre sai do resultado; o modelo lê, por último, o aviso fixo "Some results are unavailable in this Room and were left out.", sem nada do trecho.
- **O Core devolve `parents`.** O `ChunkHit` do contrato do Core ganha `parents`, os ids de que o documento descende, ele mesmo primeiro, como o Core já guarda e o filtro já usa. É um campo novo na resposta, lido da linha do documento; o `SearchHit` da porta `LibraryIndex` o repassa.
- **Origens no run.** Cada fonte recebida (`RetrievedSource`) leva `collectionIds`. O post grava em `run.origin_collection_ids` (`uuid[]`, migration 0029, anulável) as Collections das fontes que a resposta cita, na mesma transação do `message.posted` e da mudança de estado do run. Os rótulos não entram na citação do evento da Room. Uma fonte sem rótulo (gerada antes da #307 e levada por um post agendado antes do deploy) deixa a coluna vazia: origem desconhecida, nunca uma lista incompleta.
- **Sem mudança no workflow.** As activities e os comandos do workflow do run continuam os mesmos; só o conteúdo das fontes que viajam no histórico ganha um campo opcional, que o `isRetrievedSources` aceita ausente. Os históricos gravados repetem sem `patched()`, e nenhuma activity muda de assinatura.
- **Observabilidade (ADR-0014).** O span `execute_tool` ganha `agora.tool.result_dropped`, a contagem dos trechos que o G2 tirou; o contador `agora.gate.tool_result.dropped` soma por tool. A linha "run tool called" leva `droppedCount`. Nunca a consulta, o título nem o trecho.

## Alternativas rejeitadas

- **Rotular só pelo data source, sem os ids dos ancestrais:** uma Collection recortada por nó cobriria qualquer trecho do mesmo data source, e o G2 deixaria passar exatamente o que deveria pegar.
- **Uma busca por Collection, para saber de onde veio cada trecho:** uma chamada de embedding e de Qdrant por Collection a cada busca, e o rótulo continuaria dependendo do mesmo filtro que o G2 confere.
- **Conferir a versão e ler os itens em consultas separadas, como antes da #307:** um vínculo entre as duas faria a busca usar Collections de outra versão.
- **Gravar como origem as Collections de todos os trechos recebidos, e não só das citadas:** o workflow passaria a levar mais um valor ao post, com `patched()` e uma activity nova, para um registro que o G4 (#308) e o painel (#311) leem pelas citações. A garantia de que o modelo só viu Collections da Room já está no G2 e no compare-and-set do G5.
- **Pôr os rótulos na citação do `message.posted`:** o evento cresceria com ids que a web não usa, e o contrato da Room mudaria sem necessidade.
- **Descartar o trecho sem avisar o modelo:** ele tomaria a ausência por resposta ("não há nada sobre isso"), quando o certo é dizer que parte não está disponível.

## Consequências

- Mais fácil: o G4 (#308) confere as citações contra os recortes vigentes com os mesmos rótulos e a mesma `collectionsCovering`.
- Mais difícil: cada busca abre uma transação `repeatable read` curta; o contrato do Core muda com um campo novo, e o Core e o Run Worker precisam ir juntos no deploy (um Core antigo, sem `parents`, é recusado pelo adaptador e a busca falha, fechada).
- As outras tools (`list`, `find`, `cat`, `include`) não existem ainda; quando entrarem, passam pelo mesmo rótulo.
- Proibido: devolver ao modelo um trecho sem rótulo; montar o contexto sem `checkRunContext`; gravar a origem fora da transação do post.

## Como é conferido

- `packages/domain/src/modules/runs/tool-results-gate.int.test.ts`: o trecho que o índice falso devolve fora dos recortes não chega ao modelo, que lê o aviso; o passo 4 com duas Collections, com e sem o vazamento do índice; as Collections citadas gravadas no run com o post, e fora do evento da Room; a palavra-canário fora do log, com a contagem do que saiu.
- `packages/domain/src/modules/library/search-labels.unit.test.ts`: o rótulo por tabela (data source inteiro, nó, o próprio documento, Collection com dois nós, fora de todos, outro data source).
- `packages/domain/src/modules/runs/run-context.unit.test.ts`: um item de outra Room ou de outra versão derruba a montagem, sem repetir o item.
- `packages/telemetry/src/trace-tool-call.unit.test.ts` e `gate-metrics.unit.test.ts`: o atributo pelo exportador seguro e o contador por tool.
- `rust/crates/core/tests/search_filter.rs`: o trecho traz os ids de que o documento descende; `packages/domain/src/adapters/core/core-library-index.adapter.int.test.ts`: o adaptador os repassa.
- `apps/run-worker/src/activities/retrieved-sources.unit.test.ts`: as fontes com e sem rótulo, e o rótulo malformado recusado.

## Quando rever

Quando o G4 (#308) entrar; quando as outras tools de retrieval chegarem; ou se `agora.gate.tool_result.dropped` passar de zero em produção, o que aponta para um defeito no filtro do Core.

## Em linguagem simples

Tudo o que o agent lê para responder agora leva uma etiqueta de onde veio: a conversa desta Room, as instruções do próprio agent, ou a Collection da Room de onde saiu cada pedaço de documento. Se aparecer algo de outra Room no que ele ia ler, ele nem começa. Se a busca trouxer um pedaço que não é de nenhuma Collection da Room, esse pedaço é jogado fora antes de o agent vê-lo, e ele é avisado de que parte do resultado não está disponível ali. Quando a resposta é postada, o run guarda de quais Collections vieram os pedaços citados.
