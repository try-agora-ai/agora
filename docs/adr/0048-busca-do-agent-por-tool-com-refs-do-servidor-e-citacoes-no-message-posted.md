# ADR-0048: O agent busca nas Collections da Room pela tool `search_library`, cada trecho volta com uma ref do servidor, e as refs marcadas viram citações no `message.posted`

Status: proposta
Data: 2026-10-19
Origem: #250. Aplica o épico #2 ("Decisões já tomadas": só a tool `search_library`; citação como a Dust faz com o Notion, D15), os ADRs 0034 a 0038 (run, post retido, limites, telemetria), o ADR-0042 (filtro obrigatório no Core) e o ADR-0047 (Collections da Room).

## Contexto

O agent decide o que buscar e só alcança o índice por tools (#2). A porta `AgentRuntime` não registrava tools, o `message.posted` do agent não tinha citações e o Run Worker não falava com o Core. A resposta do run fica retida no workflow e entra uma vez, pelo `postRunReply` (ADR-0035); o pi roda o laço inteiro, tools incluídas, dentro da activity do modelo. O modelo pode inventar uma ref, e uma citação precisa abrir a origem: no Notion e no Drive, um endereço público; no arquivo enviado, um objeto do bucket dos Connectors.

## Decisão

- **Tools na porta.** `AgentRuntimeInput.tools` (opcional) é uma lista de `AgentTool`: nome, descrição, argumentos de texto obrigatórios e `execute(args, signal)`, que devolve o que o modelo lê (`content`) e quantos resultados há nele (`resultCount`). Só o adaptador do pi conhece o formato de tool do pi (TypeBox). Uma tool que lança devolve ao modelo um resultado de erro com texto fixo, sem a mensagem do erro, e a resposta segue.
- **Tool Gateway mínimo** (`modules/runs/tool-gateway.ts`). Monta as tools de cada tentativa do turno do modelo: `search_library(query)` só existe se a Room tiver uma Collection vinculada nessa hora; com ela, as instruções do run ganham um parágrafo fixo sobre como marcar (`:cite[ref]` ou `:cite[ref1,ref2]`). Cada chamada é um passo do run (ADR-0036), contado antes de a tool rodar; num limite, ela não roda e o laço para na chamada seguinte ao modelo. A chamada ao modelo que pede a tool é contada antes de a tool rodar (`afterModelCall`; o adaptador do pi a ouve no `beforeToolCall`, porque o pi só chama o `finishTurn` depois das tools): se ela chega ao limite, nenhuma tool dela roda. Depois das tools, `mayCallModelAgain` decide se há outra chamada ao modelo, já com o tempo ativo que as tools gastaram: uma busca que passa do limite de tempo não compra mais uma chamada que seria descartada depois de paga. Custo e passos não têm esse buraco: só a chamada ao modelo gasta custo, contado no `afterModelCall`, e o passo da tool é contado antes de ela rodar.
- **Busca da Room a cada chamada** (`searchRoomLibrary`, em `library`). Cada chamada lê de novo os itens ativos das Collections ativas vinculadas à Room e faz um recorte por data source: inteiro, se algum item o escolheu inteiro; senão, os nós escolhidos (`descends_from`). Sem Collection na hora, devolve "no content available" sem chamar o Core. A porta `LibraryIndex.search` exige ao menos um recorte no tipo (`[SearchSlice, ...SearchSlice[]]`), e o adaptador manda o filtro ao Core em toda busca. Até 8 trechos por busca (valor de partida).
- **Refs do servidor.** Cada trecho volta ao modelo dentro de `<chunk ref="…" title="…" source="…">`, com uma ref de três letras ou dígitos sorteada pelo servidor, única na tentativa. A tentativa guarda, por ref, o trecho, o título, o tipo da fonte (`notion`, `google_drive`, `file`), o endereço de origem (só `http` ou `https`) ou o id do arquivo, o documento e o data source.
- **O que o workflow guarda.** Ao fim, a activity do modelo devolve com o texto só as fontes cujas refs o texto marca (`sources`); elas ficam no histórico do workflow com a resposta e vão ao `postReply`. Uma resposta sem marca devolve o resultado de antes, sem o campo.
- **Citações no post.** `postRunReply` resolve as marcas (`citeSources`): cada ref recebida vira uma citação, numerada na ordem da primeira aparição; a marca no texto passa a apontar o número (`:cite[1]`, `:cite[1,2]`); a mesma ref repetida é a mesma citação; uma ref que o run não recebeu sai do texto, e a marca que fica sem ref sai inteira, com o espaço antes dela. As citações entram no payload do mesmo `message.posted` (`citations`, só quando há alguma: o payload cresce por adição), então repetir o post (ADR-0035) não duplica nada. A citação guarda o trecho, que a tela mostra ao passar o mouse.
- **Arquivo citado abre pela API.** `GET /rooms/:roomId/messages/:seq/citations/:number/file` confere que a pessoa lê a Room (`openRoomForReading`, que registra a abertura do Owner, ADR-0031) e que a citação é de arquivo, de uma mensagem dessa Room, e redireciona (302, `no-store`) ao endereço que os Connectors dão (`GET /v1/files/:fileId/url`): um GET assinado no bucket por 5 minutos (AWS Signature Version 4 na query). O endereço (protocolo, host, porta e caminho) é o que o próprio `S3Client` monta para o `GetObject` do objeto, lido por um middleware antes da assinatura e da rede; só a assinatura é nossa. Assim ele segue as regras do SDK: bucket com ponto em HTTPS vai no caminho, o caminho do endpoint é mantido, e `forcePathStyle` é respeitado. Quem não lê a Room recebe 404, como para uma citação que não existe.
- **O Run Worker chama o Core** com o próprio token (`run-worker` em `CORE_CALLER_TOKENS`; `CORE_URL` e `CORE_RUN_WORKER_TOKEN`, opcionais juntos).
- **Observabilidade (ADR-0014, ADR-0038).** Cada chamada de tool é um span `execute_tool <tool>` com `gen_ai.tool.name`, `agora.tool.result_count` e `agora.run.id`, filho do span do modelo; a barreira de saída aceita esse nome só com o nome de tool do código. O log "run tool called" leva a tool, a duração, os resultados e o desfecho (`found`, `empty`, `no_collection`, `limit_reached`). Contadores: `agora.run.tool.call.count` por tool e resultado, `agora.run.citation.count` e `agora.run.citation.dropped` (refs marcadas que o run não recebeu). Os dois contam toda resposta postada que marcou alguma ref, também a que só marcou refs desconhecidas. Nenhum leva consulta, título nem trecho.

## Alternativas rejeitadas

- **Refs numeradas pelo servidor (`1`, `2`…) em vez de sorteadas:** um modelo que inventa uma ref tende a escrever um número pequeno, que coincide com uma ref real e vira uma citação errada; três caracteres sorteados raramente coincidem. A Dust faz assim.
- **Guardar as refs só na activity e citar ali:** a resposta e o que ela cita sairiam do workflow em dois lugares; o post repetido não teria as fontes. Ficam juntas no resultado da activity, como a resposta (ADR-0035).
- **Devolver ao workflow todas as fontes recebidas:** até 64 passos de 8 trechos de 2 KB cada chegam perto do teto de um payload do Temporal; as não marcadas não servem ao post.
- **Ler as Collections da Room uma vez, no começo do run:** uma Collection desvinculada no meio do run continuaria alimentando a busca, contra a issue.
- **Conferir as citações no gate (G4):** fica para o épico 3; aqui só se descarta a ref que o run não recebeu.
- **`@aws-sdk/s3-request-presigner` para assinar o endereço:** seria uma dependência nova, que a issue não autorizou; a assinatura por query é curta, o teste de unidade a prende ao exemplo publicado pela AWS e o de integração ao servidor S3 do `compose.yaml`. Montar o endereço à mão também foi rejeitado (1ª revisão do #282): divergia do SDK no bucket com ponto em HTTPS e no caminho do endpoint. Trocar pelo pacote é decisão do fundador.
- **A API servir o arquivo, lendo dos Connectors:** o arquivo de até 50 MB passaria pela API; o endereço assinado deixa o bucket entregar.
- **Tools obrigatórias na porta:** todo teste e caller existente teria de passar a lista vazia; ausente quer dizer o mesmo.

## Consequências

- Mais fácil: novas tools (`list`, `find`, `cat`, `include`, épico 3) entram no Tool Gateway com o mesmo span, a mesma contagem de passos e as mesmas refs.
- O workflow do run mudou só no argumento do `postReply` (as fontes, quando há): os comandos do histórico são os mesmos, e os históricos gravados repetem sem `patched()`.
- O endpoint do bucket dos Connectors precisa ser alcançável pelo navegador; o do staging é o público do Railway.
- A web (#259) mostra cada marca `:cite[n]` como o número com o ícone da fonte, lido do `citations` do payload, e a mensagem sem `citations` como antes.
- Vazamento aceito até o épico 3 (#2): quem lê a Room lê o trecho guardado na citação e abre o arquivo citado, mesmo sem grant à Collection.
- Proibido: busca sem recorte; consulta, título ou trecho em log, span ou métrica; citação que não venha de uma ref recebida pelo run.

## Como é conferido

- `apps/run-worker/src/workflows/library-citations.wf.test.ts`: a resposta postada traz a citação do trecho encontrado.
- `packages/domain/src/modules/runs/citations.unit.test.ts`: marca conhecida, ordem, repetida, várias numa marca, desconhecida, mista e texto sem marca.
- `packages/domain/src/modules/runs/run-library-tools.int.test.ts`: sem Collection não há tool nem instrução; com Collection, a tool e a fonte marcada; Collection desvinculada no meio do run; tool como passo; com `maxSteps: 1`, a busca não roda; ref desconhecida contada como descartada; log sem a palavra-canário; endereço que não é web.
- `packages/domain/src/modules/library/search-room-library.int.test.ts`: duas Rooms, recorte de nós, Room sem Collection, desvínculo e outro workspace; o `FakeLibraryIndex` falha com filtro vazio.
- `packages/domain/src/modules/runs/post-run-reply-citations.int.test.ts`: citações no payload, ref desconhecida, post repetido e resposta sem citação.
- `packages/domain/src/modules/library/open-cited-file.int.test.ts`, `apps/api/src/routes/room-citations.routes.int.test.ts` e `room-runs.routes.int.test.ts`: o arquivo abre para quem lê a Room, 404 para os outros; as citações no log, com os ids da API.
- `packages/domain/src/adapters/pi/pi-agent-runtime.adapter.int.test.ts`, `adapters/core/core-library-index.adapter.int.test.ts` e `adapters/connectors/connectors-library-sources.adapter.int.test.ts`: tools no pi (inclusive o "não" com resultado de tool pendente, que o ADR-0036 deixava à revisão, a chamada ouvida antes da tool e o `mayCallModelAgain`), `adapters/pi/pi-run-limits.adapter.int.test.ts` (pi real e `generateRunReply`: uma busca que passa do tempo ativo deixa uma só chamada ao modelo), a busca no Core e o endereço do arquivo.
- `apps/connectors/src/adapters/s3-blob-store.unit.test.ts`: o endereço assinado é o do `S3Client`, numa matriz de path style, bucket com e sem ponto, HTTP e HTTPS, endpoint com e sem caminho, porta, IP e o endpoint da AWS.
- `apps/connectors/src/adapters/s3-presign.unit.test.ts` e `apps/connectors/src/http/files.int.test.ts`: a assinatura bate com o exemplo da AWS; o endereço baixa o arquivo do S3 do compose, a adulteração é recusada, e outro workspace recebe 404.
- `apps/run-worker/src/telemetry.int.test.ts` (palavra-canário de ponta a ponta, com API e worker em processos), `packages/telemetry/src/trace-tool-call.unit.test.ts` e `tool-metrics.unit.test.ts`.

## Quando rever

Quando o épico 3 conferir as citações no gate e trouxer as outras tools; quando a taxa de refs descartadas (`agora.run.citation.dropped`) mostrar que o modelo cita mal; ou quando o fundador preferir o pacote da AWS para assinar o endereço.

## Em linguagem simples

O agent passa a poder procurar, por conta própria, nos documentos das Collections que a Room usa, e só nelas. Cada pedaço que ele encontra vem com um código curto; quando a resposta usa um pedaço, o agent escreve o código, e o sistema transforma isso num número de citação com o título, a origem e o trecho. Código que o agent inventou é apagado da resposta. Um arquivo enviado abre por um link que vale cinco minutos, só para quem lê a Room. Nada do que se busca ou se encontra vai para os registros técnicos.
