# ADR-0042: O Core é um serviço axum com banco próprio, busca só densa numa collection do Qdrant por modelo, com o filtro obrigatório dentro dela, e entrega os tipos ao TypeScript por JSON Schema

Status: proposta
Data: 2026-10-17
Origem: #238, primeiro crate do repositório. Aplica as decisões de engenharia do épico #2 ("Decisões já tomadas") e o ADR-0012.

## Contexto

O épico 2 precisa dividir documentos em trechos, gerar embeddings e buscar só dentro das Collections que o run pode ver, com o filtro aplicado dentro do índice (#2, "Regras que valem aqui"). O ADR-0012 pôs essa parte em Rust, derivada do core da Dust, com banco e imagem próprios, tipos gerados para o TypeScript e um job de CI. Faltava escolher as peças, a forma da API e como os tipos atravessam a fronteira.

## Decisão

- **Serviço:** `rust/crates/core` (`agora-core`), com axum 0.8 e tokio. Configuração lida e validada na partida (`src/config.rs`), todos os problemas de uma vez, pelo nome da variável e nunca pelo valor.
- **Banco próprio** `agora_core` (ADR-0004), pelo sqlx 0.8 sem macros de consulta conferidas em compilação: o build não precisa de banco. As migrations são do crate (`migrations/`), embutidas no binário e aplicadas na partida, cada arquivo numa transação, sob a trava do próprio sqlx. A remoção de documento marca a linha (`status`, `removed_at`; ADR-0024), e a volta do documento cria uma linha nova.
- **Qdrant próprio, uma collection por modelo de embedding** (`<prefixo>_<modelo>`), porque vetores de modelos diferentes não se comparam. O payload de cada trecho leva `workspace_id` (com o índice que o Qdrant usa para guardar e buscar cada workspace à parte), `data_source_id`, `parents`, a chave do documento e a revisão do texto, todos indexados.
- **Filtro obrigatório, dentro do Qdrant.** O filtro é `workspace E (recorte OU recorte …)`, e um recorte é um data source e, se houver, os nós de que o resultado deve descender (`parents`). No Rust, `SearchFilter` só nasce de `SearchFilter::new`, que recusa a lista vazia e o recorte de nenhum nó; a busca do índice só aceita esse tipo. Na API, a busca sem `filter` responde `filter_missing` e a de filtro vazio, `filter_empty`, antes de gerar o embedding da consulta. Um trecho de outro workspace na resposta do Qdrant falha a busca.
- **Só busca densa**, sem BM25 nem busca por título (#2, "Decisões já tomadas"). O resultado é conferido no Postgres só para tirar documentos removidos, não para decidir acesso.
- **Embeddings:** OpenAI `text-embedding-3-small` (1536 dimensões) atrás do trait `Embedder`; sem `CORE_OPENAI_API_KEY`, um embedder falso determinístico (palavras em comum aproximam os vetores), o mesmo dos testes, e o log da partida diz isso. Lotes de 128 trechos por chamada.
- **Trechos de 512 tokens** do tokenizador cl100k, com o título como primeiro prefixo de cada trecho, pelo divisor da Dust. As seções chegam como lista plana, cada uma com `level`; o Core monta a árvore (uma seção pertence à mais próxima antes dela com `level` menor). Um título de mais de um quarto do trecho é encurtado, em vez de recusar o documento.
- **Idempotência pelo hash do texto:** o hash do modelo de embedding, do título e das seções. O modelo entra porque cada um tem a sua collection: depois de trocar de modelo, o mesmo texto não tem trechos na collection nova e é indexado de novo. O mesmo hash não chama o embedder e regrava os `parents` no payload dos trechos, mesmo quando a linha já os tem: uma mudança de `parents` que gravou no Qdrant e falhou no Postgres é desfeita pela gravação seguinte. Texto novo reaproveita o vetor de cada trecho cujo texto já estava no índice (hash do trecho, como na Dust). Duas gravações do mesmo documento correm uma depois da outra, por uma trava consultiva do Postgres numa conexão própria.
- **Teto de texto por documento:** `CORE_MAX_DOCUMENT_TEXT_BYTES`, padrão 2.000.000 bytes, contados nas seções, na ordem de leitura. O que passa é cortado no limite de um caractere, e a resposta traz `truncated` e `text_bytes`.
- **Tipos por JSON Schema.** Os corpos das requisições e respostas ficam em `src/contract.rs` (e os ids em `src/ids.rs`). O binário `core-schemas` imprime o JSON Schema deles pelo schemars; `bun run core:schemas` grava `rust/crates/core/schema/core-api.json`, com o hash desses dois arquivos, e gera dali `packages/contracts/src/core.generated.ts` pelo `json-schema-to-zod`, exportado como `CoreContract`. `bun run check:core-schemas`, no `bun run verify`, falha quando os arquivos Rust mudaram depois da geração ou quando o Zod não é o que o schema dá; o teste `schema.rs` do crate falha quando o JSON Schema versionado não é o que os tipos imprimem.
- **API interna por HTTP**, com `POST` e JSON em todas as rotas (`/v1/data-sources`, `/v1/documents`, `/v1/documents/remove`, `/v1/nodes`, `/v1/search`) e `GET /health` aberta. Erros RFC 9457 com `code` de lista fechada (ADR-0011). Ids com prefixo na borda (`workspace_…`, `datasource_…`; ADR-0013), convertidos só em `src/ids.rs`.
- **Um token por serviço chamador** (`CORE_CALLER_TOKENS=api=<token>,connectors=<token>`), de no mínimo 32 caracteres, comparado em tempo constante; o nome do serviço vai para o span da requisição. A autenticação fica na borda do sub-roteador.
- **Telemetria** por OTLP/HTTP, como `agora-core` (ADR-0033): span por requisição (método, padrão da rota, status, chamador), por gravação (trechos, reaproveitados, gerados, se cortou, tokens do embedder) e por busca (recortes, trechos devolvidos, tokens), e o histograma `core.search.duration`. Nenhum span nem log leva texto, título ou consulta (ADR-0014): o corpo inválido volta ao chamador e não vai para o log, e os erros de banco e do Qdrant saem só com o código.
- **Imagem** `rust/crates/core/Dockerfile`, com `rust/` como contexto, sobre o distroless `cc-debian12`, sem shell.

## Alternativas rejeitadas

- **Uma collection do Qdrant por workspace ou por data source:** milhares de collections e um índice a mais por Connection; a Dust usa uma por modelo com o workspace no payload, e criar ou editar uma Collection continua sem reindexar (DEC-053).
- **Filtro aplicado depois da busca, no Postgres:** devolve menos que `top_k` e, pior, deixa a busca sem filtro possível no código. O Postgres só tira os removidos.
- **Busca híbrida com BM25 agora:** o épico decidiu só densa; volta quando houver medida de qualidade que peça.
- **gRPC entre os serviços, ou tipos escritos à mão dos dois lados:** o resto do repositório fala HTTP e Zod (ADR-0002); dois lados escritos à mão divergem sem ninguém notar.
- **Rodar o `cargo` dentro do `bun run verify`:** a máquina do fundador e o job de TypeScript não têm Rust. O hash dos arquivos-fonte no schema dá o mesmo aviso sem toolchain; o teste do crate cobre o conteúdo.
- **Seções em árvore no contrato, como na Dust:** um tipo recursivo vira, no Zod, `z.lazy` com o tipo anotado à mão. A lista com `level` é a mesma árvore, e quem extrai Markdown ou PDF já a tem nessa forma.
- **sqlx 0.9:** pede Rust 1.94; o workspace está no 1.90.
- **Migrations como passo à parte, como na API:** um serviço a mais para orquestrar no deploy; o migrador do sqlx já trava contra duas réplicas.

## Consequências

- Mais fácil: o lado TypeScript chama o Core com o `CoreContract` gerado; trocar o embedder é implementar o trait.
- Mais difícil: mudar `contract.rs` ou `ids.rs` pede `bun run core:schemas` com um `cargo` à mão (ou `CARGO=<wrapper>`), mesmo para um comentário.
- Proibido: rota de busca que aceite ficar sem filtro; texto de documento, título ou consulta em log ou span; mudar `core.generated.ts` ou `core-api.json` à mão.
- O teto de corpo HTTP é de 64 MiB, porque o texto chega inteiro e o Core corta.
- Pendente: subir o Core no staging (#256); a porta em `packages/domain/src/ports/` nasce com o primeiro chamador (#243, #244, #245).

## Como é conferido

- `cargo test -p agora-core`: `search_filter.rs` (filtro de A não devolve B; outro workspace não vê este), `documents.rs` (recorte por parents, idempotência, mudança só de parents, mudança de parents desfeita depois de falhar no Postgres, troca de modelo, corte no teto, remoção marcada e vetores apagados do Qdrant, lista de nós, data source de outro workspace), `http.rs` (sem filtro e filtro vazio recusados com o código, token por serviço), `telemetry.rs` (palavra-canário fora de logs e spans), `openai.rs` (adaptador), `schema.rs`, e os testes de unidade da divisão, do corte e da recusa do filtro vazio.
- `bun run check:core-schemas` e `scripts/core-schemas.test.mjs`; `bun run check:dust` e `scripts/check-dust.test.mjs`.
- O job "Rust (fmt, clippy and tests)" do CI, com Postgres e Qdrant reais e `clippy -D warnings`; `./scripts/smoke-images.sh` sobe a imagem duas vezes no mesmo banco e confere o token, a recusa sem filtro e o span exportado.

## Quando rever

Quando a qualidade da busca medida pedir busca esparsa ou por título, quando um segundo modelo de embedding entrar (migração entre collections), ou quando o `cargo` estiver em todas as máquinas e o check puder gerar em vez de comparar o hash.

## Em linguagem simples

O núcleo que guarda e busca os documentos dos clientes virou um serviço próprio, com banco próprio. Ele quebra cada documento em pedaços, transforma cada pedaço num vetor com o modelo de embeddings da OpenAI e guarda no Qdrant, junto com a informação de a qual workspace, fonte e pasta o pedaço pertence. Toda busca precisa dizer de onde pode trazer resultados, e o próprio Qdrant só olha ali; uma busca sem essa informação é recusada. O custo é manter um serviço em Rust e regerar os tipos do TypeScript a cada mudança no contrato. O risco é um erro no filtro expor conteúdo de outra fonte, e por isso o filtro é obrigatório no tipo, na rota e nos testes.
