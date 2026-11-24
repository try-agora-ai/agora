# ADR-0159: Os limites de armazenamento do plano recusam o upload na API e param a indexação nos Connectors, que perguntam à API antes de mandar cada documento ao Core

Status: proposta
Data: 2026-11-24
Origem: #1350, fatia 8 do épico #1317 (cobrança por créditos). Aplica as decisões `canStoreFile` e `canIndexKnowledge` do [ADR-0149](0149-catalogo-de-planos-e-estado-do-plano-do-workspace.md) sobre o retrato do [ADR-0147](0147-retrato-diario-de-armazenamento-por-workspace.md), atrás da chave `BILLING_ENFORCEMENT` do [ADR-0151](0151-debito-admissao-e-parada-por-falta-de-creditos.md).

## Contexto

O fundador decidiu que, no lançamento, os únicos limites duros são créditos e armazenamento: os arquivos guardados e o conhecimento indexado. O catálogo de planos já tem os dois limites e o `policy` já tem as decisões, e o retrato diário já mede o que cada workspace guarda, mas nada aplicava os limites: um workspace passava deles sem ser barrado.

Os arquivos entram pela API (Library, a pasta de uma Collection e o anexo de uma mensagem), então a API pode decidir antes de mandá-los aos Connectors. A indexação não passa pela API: os Connectors sincronizam o Notion e o Drive sozinhos e mandam cada documento ao Core pela fila de upserts (ADR-0044). O plano e o retrato estão no banco da API, que os Connectors não leem (ADR-0004).

## Decisão

- **Mesma chave dos créditos.** Os limites só valem com `BILLING_ENFORCEMENT=on` e num plano próprio do workspace. Com a chave desligada, ou no plano `internal`, nada é recusado. A regra é a do débito-sombra (`shadowReason`), lida a cada decisão, sem cache: a troca de plano vale na hora (ADR-0149).
- **Upload recusado na API.** Os três caminhos que o retrato conta (`uploadLibraryFile`, `uploadCollectionFile`, `uploadAttachment`) perguntam `allowsFileStorage` com o tamanho do arquivo antes de chamar os Connectors: o retrato mais o arquivo não pode passar do limite (`canStoreFile`; chegar ao limite pode). Recusado, respondem `402 storage_limit_reached`, o mesmo status do `out_of_credits`, porque o que libera é um plano maior ou remover arquivos, não mandar de novo. A web diz isso no upload.
- **A checagem chega aos módulos `library` e `rooms` como função.** O módulo `billing` importa as tabelas deles; se eles importassem o `billing` de volta, o ciclo quebraria a carga do esquema. Os casos de uso recebem `allowsStorage`, e as versões que a API chama (`uploadLibraryFileWithinPlan`, `uploadCollectionFileWithinPlan`, `uploadAttachmentWithinPlan`) moram no `billing` e entregam a checagem, como `rewriteDraftWithCredits` entrega os créditos (#1338).
- **Indexação: os Connectors perguntam à API.** Antes de mandar um upsert ao Core, a cada tentativa, os Connectors chamam `GET /internal/connectors/workspaces/:workspace_id/indexing`, que responde `{ allowed }` por `allowsKnowledgeIndexing`. Quantos trechos um documento vira só se sabe depois que o Core o corta, então a pergunta é por um trecho: o workspace que o retrato mediu no limite não indexa mais nada até o plano ou um retrato seguinte abrir espaço.
- **Rota interna com o token que já existe.** A rota exige `Authorization: Bearer <CONNECTORS_API_TOKEN>`, o mesmo token que a API apresenta aos Connectors, comparado em tempo constante; não há segredo novo. Sem os Connectors configurados na API, a rota responde 404. É um `GET` (só lê), então fica fora da conferência de origem (ADR-0055), que só vale para métodos que mudam estado e com cookie. Nos Connectors, o endereço é `CONNECTORS_AGORA_API_URL`; sem ele, não perguntam e todo documento segue.
- **Documento recusado: falha com motivo e volta depois.** O upsert termina `failed` com `storage_limit_reached`, sem nova tentativa (o limite não se resolve nos minutos das tentativas). O código entra em `FAILED_FOR_NOW` (#317): o ciclo seguinte da sincronização relê o documento, e ele volta à busca quando houver espaço. Um arquivo enviado não tem ciclo; volta se for enviado de novo. A Library mostra o arquivo como "Not searchable" pelo limite.
- **API sem resposta: a indexação segue.** Se a API não responde em 5 s, responde erro ou foge do contrato, os Connectors deixam o documento ir ao Core e registram `indexing allowance unanswered` com o workspace. O limite já tem até um dia de atraso (ADR-0147), e a cobrança não deve parar a Library; o log mostra uma queda longa.
- **O agent sabe.** Num workspace com a indexação parada, o `search_library` termina a resposta com um aviso fixo: os documentos adicionados ou alterados desde então não estão nesta busca. O aviso não nomeia documento nenhum.
- **Observabilidade.** Nenhuma métrica nova: os contadores de upload da Library e dos anexos ganham o resultado `storage_limit_reached`, e o fim de cada upsert já conta o motivo da falha (#325).

## Alternativas rejeitadas

- **A API empurrar o estado da indexação para os Connectors** (no retrato e na troca de plano): exigiria um estado guardado nos Connectors, um empurrão em cada troca de plano (operador, Stripe) e na troca da chave, e uma varredura para corrigir o que se perdesse. Perguntar a cada documento é uma regra só, que vale na hora.
- **O Core recusar acima do limite:** o Core não conhece planos, e mudar `rust/` para isso fugiria da autorização do épico (só a rota de soma).
- **Esperar a API quando ela não responde** (falhar fechado, com nova tentativa): uma queda da API pararia a indexação de todos os workspaces, inclusive os sem plano.
- **Deixar atualizar um documento já indexado acima do limite:** pediria aos Connectors saber se o documento já está no Core e quantos trechos ele tinha. Fica para quando a precisão por documento importar.

## Consequências

- Uma nova direção de chamada: Connectors → API, por HTTP interno. Antes só a API chamava os Connectors.
- Acima do limite, a alteração de um documento já indexado também para; a versão anterior continua na busca até o documento ser indexado de novo.
- Duas escritas no mesmo dia ainda passam do limite, porque o retrato é diário (ADR-0147).
- Com a API fora do ar, um workspace acima do limite indexa durante a queda.

## O que reabre esta decisão

Um limite por escrita em tempo real (cobrar por trecho), uma API que não aguente uma pergunta por documento indexado, ou um plano com limites por fonte.

## Como é conferido

`packages/domain/src/modules/billing/storage-limits.int.test.ts` (limite de arquivos e de trechos, plano interno, chave desligada, troca de plano, dois workspaces), `apps/api/src/routes/storage-limits.routes.int.test.ts` (os três uploads), `apps/api/src/routes/connectors-indexing.routes.int.test.ts` (resposta por workspace, plano interno, token e rota ausente), `apps/connectors/src/adapters/http-indexing-allowance.adapter.int.test.ts` (token, ids, API fora do ar), `apps/connectors/src/workflows/upsert-document.wf.test.ts` (documento não vai ao Core e falha com o motivo), `apps/connectors/src/sync/notion-cycle.int.test.ts` (o ciclo relê o documento), `packages/domain/src/modules/runs/run-library-tools.int.test.ts` (aviso ao agent) e os testes da web das três telas de upload.
