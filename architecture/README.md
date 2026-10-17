# Arquitetura do Ágora

Modelo de arquitetura em [LikeC4](https://likec4.dev): arquitetura como código. O sistema é descrito uma vez, em arquivos `.c4`, e cada diagrama é uma vista desse modelo. Quando um elemento muda, todas as vistas que o mostram mudam junto.

Este modelo é a fonte da verdade da estrutura do sistema: que peças existem, quem fala com quem e em que épico cada peça passa a existir. As issues copiam para si o trecho de que precisam, para continuarem autocontidas. O porquê de cada escolha de engenharia fica nos ADRs, em [`docs/adr/`](../docs/adr/README.md).

O modelo descreve o produto planejado, não só o que já foi construído: a vista 8 separa o que está entregue do que ainda é plano.

## Arquivos

| Arquivo | Conteúdo |
| --- | --- |
| `specification.c4` | Vocabulário: tipos de elemento, tags de linguagem, fase e origem do código |
| `model.c4` | Pessoas, sistemas externos, serviços, módulos internos, armazenamentos e relações |
| `views.c4` | Vistas estruturais: visão geral, serviços, detalhe de cada serviço, gate, Rust × TypeScript, origem do código, fases |
| `flows.c4` | Fluxos passo a passo: 1 @menção; 2 admin da Room adiciona pessoa; 3a conectar e 1º sync; 3b manter atualizado; 3c Collection e grant; 4 background com aprovação; 5 Metis e rascunho; 6 admin da Room altera permissões da Room; 7 membro perde acesso a uma Collection da Room (suspensão); 8 dois agents na mesma mensagem (concorrência) |
| `deployment.c4` | Vista 9: destino da produção no Railway (US East), Temporal Cloud, KMS e Sandbox externos; proposta no [ADR-0021](../docs/adr/0021-railway-production-hosting.md), aguardando aprovação do fundador no pull request, sem ambiente provisionado; vista 10: o ambiente de staging (#141), com web, API, Postgres e Valkey ([roteiro](../docs/staging.md)) |

## Como validar e gerar o site

Na raiz do repositório, com o Node.js 24 do `.nvmrc`:

```bash
bun run arch:validate                                  # confere sintaxe e referências; é o que o CI roda
npx -y likec4@1.59.4 start architecture             # site interativo local, recarrega ao salvar
npx -y likec4@1.59.4 build architecture -o architecture/dist --output-single-file --use-hash-history --base ./
```

A versão do LikeC4 é fixada no script `arch:validate` do `package.json`; use a mesma nos outros comandos. `architecture/dist/` é saída gerada e não é versionada (o `.gitignore` já cobre `dist/`).

A extensão LikeC4 do VS Code dá autocomplete e preview ao lado do código. `npx -y likec4@1.59.4 mcp architecture` expõe o modelo a agentes de código via MCP.

## Como se mantém vivo

- **Mudou a arquitetura num pull request, muda o modelo no mesmo pull request.** Peça nova, peça removida, relação nova entre peças ou mudança de quem é dono de um dado: tudo isso altera `model.c4`, e as vistas e os fluxos que mostram a peça.
- **A marca de progresso é atualizada no pull request que entrega a peça.** Quem começa a construir uma peça acrescenta `#construindo` ao elemento; o pull request que a entrega troca por `#entregue`. Sem marca, a peça é só plano.
- **O CI roda `bun run arch:validate` em todo pull request** (job "Architecture model"). Ele confere sintaxe e referências, não se o modelo corresponde ao código: isso é da revisão.
- Hoje só o módulo Identity da API está marcado como `#entregue` (#9). Room Engine e Policy Kernel estão `#construindo` desde a #11 (Rooms, membros e `canReadRoom`); a #12 acrescentou o log da Room (`room_event`, `appendEvent`, idempotência por `event_id`) e `canPostMessage`; a #14, os eventos de membros (`member.added`, `member.removed`, `member.promoted`, `member.demoted`, gravados pelo `appendEvent` na mesma transação da mudança), `canJoin`, `canManageMembers` e `canRemoveMember`; a #115, a Room padrão e a renomeação de Room pelo admin (`room.renamed`, `canRenameRoom`). Eles seguem `#construindo` até os eventos de agents. O Realtime Gateway foi construído na #13 (stream SSE por aba, retomada por `seq`, aviso no Valkey depois do commit) e está `#entregue` desde a #15, que acrescentou presença e "digitando", efêmeros no Valkey. Room Orchestrator, Run Worker, Run Executor e Agent Runtime estão `#construindo` desde a #18: o run nasce `queued` com a menção, entra pela fila do agent na Room (ADR-0034), roda como workflow do Temporal no Run Worker, com o loop do pi atrás da interface `AgentRuntime`, e grava `working` e `done` no log da Room; a resposta ainda não é postada (#19). Core, Ingestion, Library Index, Search e Qdrant estão `#construindo` desde a #238: o Core recebe documentos, divide em trechos, gera embeddings e busca só dentro do filtro obrigatório (ADR-0041), mas ainda não tem chamador nem está no staging (#256). O resto ainda é plano.

## Convenções

- Elementos com tag de linguagem (`#rust`, `#typescript`, `#python`), fase (`#v1`, `#v15`, `#v2`) e origem (`#fork-dust`, `#porte-dust`, `#adotado`, `#proprio`). Elementos do gate (G0–G5 e Output Checker) e os que garantem o acesso da Room levam `#gate`.
- `metadata` registra origem do código e regras de produto aplicadas no elemento.
- Relações `-[async]->` são assíncronas (filas, eventos, workflows); `-[dados]->` são leitura e escrita em armazenamento.
- As descrições e os `metadata` dos elementos citam regras de produto pelo identificador, como "(DEC-050)" ou "ROOM-02". Veja a seção abaixo.

## Decisões de produto

Os identificadores `DEC-NNN`, e os das fichas de módulo (como `ROOM-02`), são do registro de decisões de produto, mantido fora deste repositório, no espaço de planejamento; este arquivo não o resume, para não haver uma cópia que envelhece. As decisões de engenharia estão em [`docs/adr/`](../docs/adr/README.md).

## Roteiro vivo

As vistas 7.1 a 7.6 mostram a v1 épico a épico: em verde o que o épico constrói, em azul o que já veio antes, em cinza o que ainda não existe. A v1 tem seis épicos: Room viva, Library na Room, Permissões e gate, Ações e vários agents, Skills e Metis. Cada elemento carrega a tag do primeiro épico em que passa a existir (`#e1` a `#e6`). Quando um épico posterior altera uma peça que já existia, ela ganha também a tag dele, sem perder a anterior: é o caso do épico 5 (Skills), que toca o catálogo de agents e Skills, o Run Executor, o Agent Runtime, o Tool Gateway e a web. A vista 8 mostra o progresso, a partir das marcas `#construindo` e `#entregue` (veja "Como se mantém vivo"). O planejamento em texto (roteiro, épicos e rascunhos de issue) fica fora deste repositório; aqui, a fonte da verdade do trabalho são as issues do GitHub.

## Em aberto

- Contrato com a TypeSafe (DPA, cláusulas da ANPD, retenção) e avaliação do Jev em português.
- Confirmar a política de falha ou demora do classificador fora da sombra (recomendação: nova tentativa, depois libera com registro; Rooms sensíveis seguram).
- O que a pessoa vê quando a resposta é segurada e o tempo máximo de espera (DEC-051).
- Suspensão (fluxo 7): se suspensos contam como membros atuais ao ampliar as permissões (fluxo 6).
- Contrato de retenção de dados com a OpenAI (DEC-062).
- Testes do pi numa activity do Temporal e do OpenTelemetry com Hono (DEC-058). Hospedagem, região e destino do Qdrant propostos no [ADR-0021](../docs/adr/0021-railway-production-hosting.md), aguardando aprovação do fundador no pull request; fornecedores de KMS e Sandbox ainda a escolher nas issues que os usam. A observabilidade é o Grafana Cloud, sem coletor ([ADR-0033](../docs/adr/0033-otlp-direto-para-o-grafana-cloud.md)).
- Desenho da área Manage (DEC-060).
- Tetos de agents por mensagem, de runs por Room e de fila; tempo máximo de espera entre runs (DEC-055).
- Discovery aprofundado de agent acionando agent (DEC-055).
