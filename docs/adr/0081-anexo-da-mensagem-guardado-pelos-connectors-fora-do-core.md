# ADR-0081: O anexo da mensagem é guardado pelos Connectors, fora do Core, e vai no payload do `message.posted`

Status: proposta
Data: 2026-10-31
Origem: #709, fatia (c); decisão do fundador de 2026-10-31 no comentário da issue.

## Contexto

A barra de escrita da Room ganha o anexo: o arquivo vai junto da mensagem, como na Dust, e o agent mencionado lê o anexo. Até aqui, só a Library guardava arquivos: o Owner envia pela API, os Connectors guardam no armazenamento de objetos e mandam o texto para o Core (ADR-0046). A API não tem armazenamento de objetos próprio, e cada serviço é dono do seu banco.

## Decisão

- **Onde fica:** os Connectors guardam o anexo no armazenamento de objetos que já usam, em `attachments/<workspace>/<id>`, e registram a linha em `message_attachment` (workspace, Room, nome, tipo, tamanho, quem enviou) no banco próprio deles. O anexo não vai para o Core: não entra na busca da Library nem em Collection nenhuma.
- **Como chega:** a web envia o arquivo antes da mensagem, por `POST /rooms/:roomId/attachments`, para quem pode postar na Room (`canPostMessage`, e a Room não arquivada). A API confere o tamanho (até 10 MB) e o tipo pelo nome (imagens png, jpg, gif e webp, pdf, txt, md, csv, docx, pptx e xlsx) e entrega aos Connectors pelo HTTP interno (ADR-0044).
- **Como vai com a mensagem:** `PostMessageBody.attachments` traz até 5 ids. Antes de travar a Room, `postMessage` pergunta aos Connectors quais desses ids são anexos daquela Room daquele workspace; um que não for recusa a mensagem inteira (`attachment_not_found`). O payload imutável do `message.posted` guarda id, nome, tipo e tamanho de cada anexo. Sem tabela nova no banco da API.
- **Como abre:** `GET /rooms/:roomId/attachments/:fileId` responde um redirect para um endereço assinado por 5 minutos, como o arquivo de uma citação (ADR-0048), para quem lê a Room; os Connectors conferem o workspace e a Room de novo. Quem não lê a Room recebe 404. O endereço assinado pede ao armazenamento `Content-Disposition: attachment` com o nome do arquivo escapado como manda a RFC 5987 (`filename*=UTF-8''…`) e o `Content-Type` do tipo aceito: o arquivo baixa com o nome com que foi enviado, sem abrir no lugar. O `X-Content-Type-Options: nosniff` fica de fora porque o armazenamento não o deixa pedir pelo endereço e porque o arquivo nunca é servido na origem do app, só na do armazenamento, o que já impede que um conteúdo enviado rode como página do Agora (revisão da #709).
- **Observabilidade (ADR-0014):** o contador `agora.room.attachment.upload.count`, só com o resultado. O nome e o conteúdo do arquivo não vão para log nem para a telemetria.
- **O agent lendo (#709, fatia c2b):** o Run de um agent mencionado lê, na hora do run, os anexos da mensagem que o chamou, por `GET /v1/attachments/:id/content` dos Connectors, filtrado por workspace e Room, com o mesmo token da API. Os Connectors devolvem o texto (md, txt e csv lidos ali; pdf, docx e pptx extraídos pelo Core, com o teto de 2 MB do ADR-0042), a imagem em base64, ou o motivo de não ler (xlsx, que o Core não extrai; texto que não é UTF-8; arquivo sem texto ou ilegível). O texto entra no contexto, numa tag `<attachment>` logo depois da mensagem, cortado pelo que o orçamento de tokens deixa depois dela e marcado `cut`; a imagem vai ao modelo só se ele lê imagens (pelo catálogo do pi), e ao que não lê vai uma linha com o nome dela; o ilegível vira uma linha com o motivo. Connectors ou Core fora do ar não falham o run: o anexo vira "unavailable". Mensagens anteriores só nomeiam seus anexos. Nada do conteúdo vai para log nem telemetria: a linha "run attachments read" conta textos, imagens e ilegíveis.

## Alternativas rejeitadas

- **Armazenamento de objetos próprio da API:** uma dependência nova (o cliente S3) e uma tabela no banco da API para a mesma função que os Connectors já cumprem.
- **Guardar como arquivo da Library:** só o Owner envia à Library, e o arquivo entraria na busca de todos os agents do workspace.
- **Tabela de anexos na API:** o payload do evento já é imutável e diz o que a mensagem levou; a tabela duplicaria esse registro.

## Consequências

- O primeiro run sobre um anexo paga a leitura dele: buscar o objeto e, para pdf, docx e pptx, a extração do Core; não há cache, e um segundo run lê de novo.

- Um anexo enviado e não usado numa mensagem fica guardado; a limpeza fica para quando o volume pedir.
- Postar uma mensagem com anexo faz uma chamada aos Connectors antes da transação; sem anexo, nada muda.
- Os Connectors passam a guardar arquivos fora da Library, e o modelo em `architecture/` mostra a nova relação.

## Como é conferido

`apps/connectors/src/http/attachments.int.test.ts` (guardar, listar por Room e por workspace, endereço, nome fora do log), `packages/domain/src/modules/rooms/attachments.int.test.ts` (limites, quem envia, anexo de outra Room ou de outro workspace, quem abre), `apps/api/src/routes/room-attachments.routes.int.test.ts` (rotas, 413, 415, 404 entre workspaces), `packages/contracts/src/attachments.unit.test.ts` (formatos) e, no pull request da tela, os testes do compositor e da Room.

## Quando rever

Quando o anexo precisar ser removido, ter retenção própria, ou passar de 10 MB.

## Em linguagem simples

O arquivo que a pessoa anexa a uma mensagem fica guardado no mesmo lugar dos arquivos da Library, mas separado deles: não aparece na busca. Só quem lê a Room consegue abrir, por um link que vale cinco minutos.
