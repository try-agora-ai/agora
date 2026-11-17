# ADR-0127: Os vetores do Core ficam no próprio Postgres dele, em pgvector, gravados na mesma transação que o documento

Status: proposta
Data: 2026-11-17
Origem: #1073 (decisão do fundador em 2026-11-17, na triagem para o lançamento: tirar o Qdrant). Emenda o ADR-0042 (índice, protocolos #323, #324, #372, #506 e #507) e o ADR-0061 (remoção do data source no Core). Aplica o ADR-0004, o ADR-0007 e o ADR-0013.

## Contexto

O ADR-0042 pôs os trechos num serviço à parte, o Qdrant, com uma collection por modelo. Dois bancos sem transação comum pediram protocolos de consistência (revisão publicada, gerações, registro antes da escrita, limpezas pendentes, varredura periódica, rodadas de profundidade na busca) e um serviço com estado a mais para operar (backup, observação, capacidade, órfãos). No volume do lançamento, a busca cabe no Postgres do próprio Core.

## Decisão

- **Tabela `chunk` no banco `agora_core`** (migration `0007_chunk`), com a extensão `vector` (pgvector 0.8), criada pela própria migration. Cada linha: `id` (uuidv7), workspace, data source, documento (chave estrangeira composta para `document`, `ON DELETE CASCADE`), `chunk_offset`, `chunk_hash`, `text`, `model` e `embedding`. Só os trechos da revisão que a linha do documento publicou.
- **Uma dimensão por modelo.** A coluna é `vector` sem dimensão; cada modelo tem um índice **HNSW** (`vector_cosine_ops`) parcial, sobre a expressão `embedding::vector(N)` e `WHERE model = '<modelo>'` (`text-embedding-3-small`, 1536, e o falso `fake-v1`, 256). A busca escreve o modelo como literal e a dimensão nos casts (`index::ChunkIndex::search_sql`): o Postgres só usa um índice parcial quando a condição da consulta o implica no planejamento, o que um parâmetro não faz num plano genérico. Modelo novo pede o índice dele numa migration.
- **Filtro obrigatório no SQL.** `SearchFilter` continua o único tipo que a busca aceita (ADR-0042). Vira uma consulta só: `workspace = $ws AND model = '<modelo>'`, documento e data source ativos, `EXISTS` de um recorte que casa (data source e, se houver, `parents && nós`), e o corte por tempo na data que a linha publicou (#319), ordenada pela distância de cosseno com `LIMIT top_k`. O resultado é conferido no Rust: um trecho de outro workspace falha a busca. O score é `1 - distância`, o mesmo cosseno do Qdrant.
- **Varredura iterativa.** Toda conexão do pool roda `SET hnsw.iterative_scan = strict_order; SET hnsw.ef_search = 100` (`index::SESSION_SETTINGS`): quando o HNSW é usado e o filtro descarta candidatos, a varredura continua, na ordem da distância, até ter `top_k`. Quando o filtro deixa poucos trechos (um workspace pequeno), o planejador escolhe o índice de workspace e ordena exato.
- **Escrita numa transação.** A linha do documento, a troca dos trechos (`DELETE` dos antigos e `INSERT` dos novos, em lotes de 256) e a versão (#288) são publicadas numa transação, que também segura o data source ativo (`FOR SHARE`, ADR-0061). O embedder roda antes, fora dela. A remoção do documento marca a linha e apaga os trechos numa transação; a do data source marca o data source, os documentos e apaga os trechos numa transação.
- **O que continua do ADR-0042:** a trava consultiva por documento (ordem das escritas, #288), o hash da revisão com o modelo dentro, o reaproveitamento do vetor pelo hash do trecho (lido do Postgres, como texto do pgvector, sem converter), e o atalho do mesmo hash, que agora confere no Postgres que a revisão tem os trechos do modelo atual; faltando, refaz pelo caminho completo e conta em `core.revision.repairs` (`kind=missing_chunks`).
- **O que sai:** as gerações (#323), o registro antes do índice e a varredura com `CORE_INDEX_SWEEP_*` (#507), as limpezas pendentes e seus gauges (#324), a coluna `document.collection` e a limpeza da collection antiga (#372), as rodadas de profundidade da busca e seus atributos no span (#506), o contador `core.revision.divergences`, a dependência `qdrant-client` e as variáveis `QDRANT_*`.
- **Infraestrutura:** o Postgres do `compose.yaml`, do CI e do smoke é a imagem `pgvector/pgvector:0.8.6-pg18-trixie` (o Postgres oficial com a extensão), fixada por digest; o do staging troca a imagem do serviço pela mesma, mantendo o volume (`docs/staging.md`). Sai o serviço do índice à parte.

## Alternativas rejeitadas

- **IVFFlat:** pede treino com os dados já presentes (as listas se calculam na criação do índice) e perde qualidade quando os dados mudam depois; o HNSW aceita escrita contínua.
- **Coluna `vector(1536)` fixa:** o embedder falso dos testes e do desenvolvimento tem 256 dimensões; uma coluna por dimensão ou uma tabela por modelo repetiriam o código. A expressão com cast por modelo é o padrão que a documentação do pgvector indica.
- **Reindexar o staging a partir das fontes:** os Connectors não têm resincronização completa, e os arquivos enviados não teriam de onde voltar. A passagem copia os vetores da revisão publicada de cada documento ativo, uma vez, com um script avulso publicado na #1073, e confere a completude por SQL; o que faltar se repara na próxima escrita do documento.
- **Banco à parte só para os vetores:** um serviço com estado a mais, que é o que a decisão tira; o ADR-0004 já dá ao Core o banco dele.
- **Configurar o HNSW por transação a cada busca:** três idas a mais ao banco por busca; a configuração por conexão vale para todas.
- **Carregar o texto dos trechos na ordenação:** com a ordenação exata do workspace, levar o texto de cada trecho pelo `Sort` dobrava o tempo; a busca ordena só ids e distância e lê o texto dos `top_k` depois.

## Consequências

- Mais fácil: uma falha no meio de uma escrita ou de uma remoção não deixa nada para limpar; o Core não tem laço periódico nem variável de varredura; o mesmo backup do Postgres leva os documentos e os vetores; os testes rodam só contra o Postgres.
- Mais difícil: o Postgres compartilhado do staging (e, no começo, o da produção) carrega os vetores, cerca de 6 kB por trecho em 1536 dimensões mais o índice; trocar o modelo por um de outra dimensão pede migration com o índice novo (#505). A busca medida na #1073, com o mesmo corpus e as mesmas perguntas, devolveu os mesmos cinco primeiros em todas as 150 perguntas, com p95 de 25 ms contra 11 ms no índice anterior (com o embedder falso; a chamada de embedding da consulta à OpenAI pesa mais que isso numa busca real).
- A imagem do Postgres local muda de Alpine para Debian: um volume criado antes ordena texto de outro jeito e pede `reindexdb --all` uma vez (`docs/DEVELOPMENT.md`).
- O ADR-0110 recusou pgvector para a memória da Room porque a imagem não trazia a extensão. A imagem agora traz; isso não decide a memória, que continua sem índice vetorial (ADR-0116). O gatilho dos evals passa a se chamar "do índice vetorial".
- Proibido: busca sem `SearchFilter`; trecho gravado ou apagado fora da transação do documento; modelo de embedding sem índice próprio na migration.

## Como é conferido

- `cargo test -p agora-core`, contra Postgres com pgvector: `search_filter.rs` (filtro de A não devolve B; outro workspace não vê este, e o teste falha quando a condição do workspace ou a dos recortes sai do SQL, conferido na #1073), `revision_recovery.rs` (falha na linha, nos trechos ou na versão não muda nada; documento novo cujos trechos falham não deixa linha; trechos perdidos repostos pelo mesmo texto), `data_source_removal.rs` (remoção que falha no meio não muda nada; trechos de dois modelos apagados; upsert em andamento não publica), `search_depth.rs` (150 trechos mais próximos fora do filtro não tiram os `top_k` de dentro), `model_change.rs` (a busca só lê o modelo atual; a escrita sob outro modelo troca os trechos; a remoção apaga os de qualquer modelo), `revision_telemetry.rs` (o reparo contado e logado só com ids), e os testes de unidade de `index.rs` (o vetor ida e volta sem perda; o SQL com o workspace, os recortes e o modelo literal) e de `filter.rs`.
- `scripts/smoke-images.sh`: a imagem aplica as migrations (a tabela `chunk` existe) só quando sobe, e a recusada não as aplica.
- `bun run arch:validate`.

## Quando rever

Quando a busca passar de 100 ms no p95 medido em produção, quando um workspace passar de alguns milhões de trechos, ou quando o Postgres do Core precisar de recursos que o dos outros serviços não pode dividir: separar o banco do Core (ADR-0004, só trocar o endereço) vem antes de voltar a um serviço de índice.

## Em linguagem simples

Os pedaços dos documentos e os números que representam o sentido de cada um passam a ficar no mesmo banco de dados que o Core já tinha, com uma extensão do Postgres feita para isso, em vez de num serviço separado. Assim, gravar um documento e os seus pedaços é uma operação só: ou tudo entra, ou nada entra, e não há mais rotinas para arrumar o que um dos dois lados perdeu. A busca devolveu exatamente os mesmos resultados que antes na comparação, um pouco mais devagar, ainda bem abaixo do tempo que a OpenAI leva para entender a pergunta. O custo é um banco maior e uma migração quando o modelo de embeddings mudar de tamanho; o risco continua sendo um erro no filtro expor conteúdo de outro lugar, e por isso o filtro segue obrigatório no tipo, no SQL e nos testes.
