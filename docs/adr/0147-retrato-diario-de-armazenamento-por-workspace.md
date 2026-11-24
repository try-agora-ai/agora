# ADR-0147: O armazenamento de cada workspace é medido num retrato diário na API, com as somas que os Connectors e o Core dão por HTTP

Status: proposta
Data: 2026-11-24
Origem: #1319 (fatia 3 do épico #1317); discovery `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing-mercado.md`, §C.4

## Contexto

O fundador decidiu que o armazenamento das bases de conhecimento tem limite por plano (épico #1317). Os bytes já existem, espalhados por dois serviços que são donos dos seus bancos (ADR-0004): os Connectors guardam `uploaded_file.size_bytes` e `message_attachment.size_bytes`; o Core guarda `document.text_bytes` e os trechos com vetores em `chunk` (ADR-0128). Nada soma por workspace, e a API não pode ler essas tabelas.

## Decisão

- **Cada serviço soma o que é seu, por uma rota interna de leitura atrás do token que já protege as outras:**
  - Connectors: `POST /v1/storage` com `{ workspace_id, file_ids }` devolve, por data source, quantos arquivos enviados e quantos bytes, sem os removidos (o objeto do removido fica no bucket pelo ADR-0024, mas deixa de ser do workspace), o total dos anexos de mensagem e os bytes de cada arquivo pedido que é do workspace e está ativo. É `POST` porque a lista de arquivos pode ser longa.
  - Core: `POST /v1/storage` com `{ workspace_id, selections }`, na forma de `/v1/data-sources/list`, devolve cada data source ativo (os vazios com zeros) com os documentos ativos, a soma de `text_bytes` deles e a contagem de trechos; e, para cada seleção (nós de um data source escolhidos juntos), a soma sobre os documentos ativos distintos que são ou descendem de algum dos nós (`parents && node_ids`), cada documento uma vez.
  - Só ids e números saem dessas rotas; nenhum nome de arquivo, título ou texto.
- **A API guarda um retrato por workspace e dia (UTC)** na tabela `storage_snapshot` do módulo `storage`: os totais, as mesmas somas por data source (`data_sources`, jsonb) e as somas de cada Collection ativa naquele dia (`collections`, jsonb). Uma constraint única em `(workspace_id, day)` garante um retrato por dia, mesmo com duas réplicas ao mesmo tempo: o segundo insert do dia não faz nada.
- **Quem tira o retrato é uma varredura do Run Worker** (`takeStorageSnapshots`, a cada 10 min, no molde das outras varreduras do `main.ts`), não uma Routine: Routine, no glossário, é o pedido agendado a um agent numa Room (ADR-0123). Cada rodada pega até 100 workspaces sem o retrato do dia, lê os itens das Collections, pergunta aos dois serviços fora de qualquer transação e grava. A soma de uma Collection junta os data sources que ela escolheu inteiros com, nos que escolheu só por nó, os documentos sob esses nós (pela seleção do Core) e os arquivos escolhidos (`file_<id>`, pelos Connectors). Se um dos dois não responde, não grava nada para aquele workspace: o retrato anterior continua sendo o último, e a próxima rodada do mesmo dia tenta de novo.
- **A leitura** (`readStorageUsage`) devolve o último retrato: os totais do workspace para quem vê o Usage (`canSeeUsage`, ADR-0107) e, por Collection, só as que a pessoa vê, com o mesmo filtro da lista de Collections (`canSeeCollection`, ADR-0045 e ADR-0107): um Manager sem grant não recebe id, nome nem soma de uma Collection restrita.
- **Sem teto de contagem nas seleções nem nos arquivos pedidos.** Cada upload numa Collection é um nó dela (ADR-0101), sem limite de quantidade; um teto faria o workspace perder o retrato inteiro do dia. O que limita é o corpo da requisição (64 MB nos dois serviços), e os Connectors consultam a lista como um único parâmetro de array, abaixo do teto de parâmetros do Postgres.
- **Duas réplicas ao mesmo tempo** medem o mesmo workspace no máximo duas vezes; a constraint guarda o primeiro retrato, e a segunda não conta como falha.
- **Observabilidade:** cada rodada escreve uma linha `storage snapshots taken` com a duração, quantos workspaces, quantos retratos e quantas falhas; cada falha escreve `storage snapshot failed` com o workspace e o serviço. Só ids e números.

## Payload das sincronizações

Conferido nesta issue: o payload de cada upsert (`document_upsert.payload_key`, `upserts/<workspace>/<upsert>.json` no bucket dos Connectors) **não é apagado** depois de indexado; a porta `BlobStore` nem tem `delete`, e o ADR-0044 já registrava isso como pendente. O retrato não o conta, porque não é conteúdo que o cliente guardou, mas é custo nosso. O que fazer, em issue própria: apagar o payload quando o upsert termina (`indexed`, `truncated` ou `failed` sem nova tentativa) ou pôr uma regra de ciclo de vida no prefixo `upserts/` do bucket, com prazo maior que o das novas tentativas.

## Consequências

- Mais fácil: a fatia que aplica os limites (upload recusado, indexação parada) lê um número que já está no banco da API, sem chamar dois serviços a cada escrita.
- Mais difícil: o número tem até um dia de atraso, e duas escritas no mesmo dia podem passar do limite; o discovery aceita isso (sem trava, como no agentes.chat).
- A soma por Collection é a do dia do retrato: uma Collection criada ou mudada depois só aparece com os itens novos no retrato seguinte.

## Alternativas rejeitadas

- **Somar na hora da leitura:** cada leitura chamaria dois serviços e a aplicação dos limites dependeria dos dois estarem de pé.
- **Workflow ou Schedule do Temporal por workspace:** mais peças para uma tarefa que uma varredura com cursor já faz, como os digests das Collections.
- **Atualizar o retrato a cada execução do dia:** apagaria a garantia de "um por dia" e trocaria um retrato bom por um parcial se um serviço falhasse no meio.

## O que reabre esta decisão

Um limite que precise de precisão por escrita (cobrar por byte em tempo real), ou uma tela que mostre o tamanho de cada nó de uma Collection.
