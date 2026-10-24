# ADR-0058: Os detalhes da Connection vêm de onde já moram: quem enviou e desde quando reconectar nos Connectors, os títulos no Core, o nome do ignorado na lista de trabalho, os filhos da fonte sob demanda e a conta recusada pelo cofre

Status: proposta
Data: 2026-10-23
Origem: #298. Emenda o ADR-0046 (arquivo enviado), o ADR-0050 (`drive_node` sem nome) e o ADR-0051 (reconexão). Aplica o ADR-0004 (um banco por serviço), o ADR-0042 (o Core guarda títulos) e o ADR-0014 (nome nem texto em log).

## Contexto

As telas de Connections e Files (#257) deixaram de fora estados do desenho da #240 porque a API não dava os dados: a lista de cortados e ignorados de uma Connection, os filhos de uma raiz no diálogo de escolha, quem enviou cada arquivo (também na citação, #242), desde quando a Connection precisa reconectar e qual conta a reconexão recusou. A issue pede decidir onde guardar quem enviou. Os Connectors não guardam título nem nome de documento (ADR-0049, ADR-0050), e o cofre não devolvia a conta que recusava.

## Decisão

- **Quem enviou fica nos Connectors**, na linha do arquivo: `uploaded_file.uploaded_by` (id do usuário da API, sem prefixo, migration `0014_connection_details` dos Connectors), gravado pelo `POST /v1/files` com o `uploaded_by` que a API manda, o da pessoa autenticada. Anulável: o arquivo enviado antes não tem, e a tela não diz ninguém. A API resolve o nome pelas pessoas que estão ou estiveram no workspace (`findPeopleNamesEverInWorkspace`), então quem saiu continua nomeado e um id de fora não vira ninguém. "Connected by" de Files é quem enviou o primeiro arquivo, e quando: não há linha nova na API.
- **A citação de um arquivo** pergunta aos Connectors só os arquivos citados (`GET /v1/files?file_ids=…`, até 256 por chamada), uma vez por página do log, e devolve `uploadedBy` (o nome) no estado da citação (#285).
- **Desde quando reconectar** fica no `connector`: `needs_reconnecting_since`, gravado pela mesma escrita que marca "needs reconnecting" (do relógio das deps) e limpo pela reconexão; uma recusa seguinte não o move. Um check recusa o valor numa Connection autorizada. A Connection marcada antes desta migration fica sem data, e a tela diz só "Nothing new syncs".
- **Cortados e ignorados** são lidos da lista de trabalho, contados como o estado do sync conta (`countDocuments`, `countDriveDocuments`), por página: `GET /v1/connectors/documents?list=cut|skipped&after=&limit=`, na ordem do id da linha (cursor opaco, até 100 por página). Os Connectors devolvem o nó, o nó pai (`parents[2]`) e o motivo; o título do documento cortado e o do pai vêm do Core (`findNodes`, uma chamada por página), na API. O arquivo ignorado nunca foi ao Core: o nome dele fica em `drive_node.skipped_name`, só enquanto o nó está `skipped` (um check o impõe, e toda escrita que tira o nó de `skipped` o apaga), e nunca vai a log. Sem conteúdo, como pede a issue; sem o tamanho, que a issue não pede.
- **Os filhos de um nó** vêm da fonte, sob demanda, pelo token da Connection, como as raízes: `GET /v1/connectors/children?node_id=&kind=`. No Notion, as páginas e bases de dados entre os blocos de uma página, com o título do bloco; uma base de dados não abre. No Drive, as pastas de uma pasta ou de um shared drive, no drive da pasta. O nó que a conta não vê é 404 (`node_not_found` na API). Um filho é mostrado como a escolha da raiz o cobre, desligado: a seleção continua de raízes (ADR-0049).
- **A conta recusada** vem do cofre: o 409 `account_mismatch` leva `account` (id, nome, email; nunca token), e a conta é conferida (`check_account`) antes da comparação. A volta à web leva `refused_name` e `refused_email` na query, ao lado de `error=reconnect_other_workspace` (`ReconnectRefusedQuery` em `contracts`); a web lê uma vez e limpa o endereço, como já fazia com o código.
- **O progresso do envio** é do navegador: o envio de arquivo passa por `XMLHttpRequest`, cujo `upload.onprogress` dá os bytes enviados, atrás da forma de `fetch` (`ProgressFetch`, `apps/web/src/lib/api.ts`), porque `fetch` não informa o envio.

## Alternativas rejeitadas

- **Quem enviou numa tabela da API:** o id do arquivo nasce nos Connectors; gravar depois da resposta deixa um arquivo sem autor se a API cair no meio, e a citação teria de juntar dois bancos. Na linha do arquivo, nasce com ele.
- **Título de todo nó nos Connectors:** duplicaria o que o Core guarda e contrariaria o ADR-0049; só o ignorado, que o Core nunca recebe, precisa do nome.
- **Os filhos lidos do Core:** antes da primeira seleção o Core não tem nada da Connection, e o diálogo serve justamente para escolher o que vai para ele.
- **Escolher um filho à parte da raiz:** muda a regra da seleção (só raízes) e a lista de trabalho; fica como decisão do fundador, no pull request.
- **A conta recusada gravada na Connection da API:** pede schema novo que a issue não pede, para um aviso que só vale na volta.
- **Tamanho do arquivo ignorado:** o desenho mostra, a issue pede só título e motivo; seria mais uma coluna com dado da fonte.

## Consequências

- Mais fácil: a página da Connection lista o que ficou de fora sem ler a fonte; a citação de arquivo diz quem enviou sem tocar o Core.
- Mais difícil: um nome de arquivo da fonte passa a morar nos Connectors, enquanto ele estiver ignorado; o e-mail da conta recusada passa pela query do navegador, uma vez.
- Proibido: o nome do ignorado, o e-mail recusado ou o título num log ou num span; o `skipped_name` num nó que não está `skipped`.

## Como é conferido

- Connectors: `src/http/files.int.test.ts` ("each file keeps who sent it…"), `src/sync/reconnect.int.test.ts` ("the connector keeps since when it needs reconnecting…"), `src/sync/drive-sync.int.test.ts` ("the skipped files are listed with their name and reason…", com dois workspaces), `src/http/notion.int.test.ts` ("opens a page into…", "a page past the ceiling of text…") e `src/http/drive.int.test.ts` ("opens a folder or a shared drive…"); os checks `drive_node_skipped_name_check` e `connector_needs_reconnecting_since_check`.
- Cofre: `rust/crates/credentials/tests/reconnect.rs` ("another_account_is_refused…").
- API e domínio: `library-files.routes.int.test.ts`, `library-connection-sync.routes.int.test.ts`, `library-reconnect.routes.int.test.ts`, `citation-states.int.test.ts` e os testes dos adaptadores.
- Web: `Work.files.test.tsx`, `Work.connections.test.tsx` e `room-citations.test.tsx`.

## Quando rever

Se o fundador decidir que um filho pode ser escolhido à parte da raiz; se a lista de ignorados precisar do tamanho; ou se outro ponto da API precisar da conta recusada fora da volta do provedor.

## Em linguagem simples

A página de cada Connection agora mostra o que ficou cortado e o que foi ignorado, quem enviou cada arquivo, desde quando a conexão precisa ser refeita e qual conta foi recusada, e o envio mostra a porcentagem. Cada dado fica onde já existia: o serviço que guarda os arquivos passa a guardar quem enviou, e só o nome dos arquivos ignorados, que antes não guardava; o risco é guardar um nome a mais, por isso ele some quando o arquivo deixa de ser ignorado e nunca vai para os logs.
