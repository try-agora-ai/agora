# ADR-0084: O rascunho é reescrito pelo modelo do workspace no Run Worker, por um workflow curto que só leva ids

Status: proposta
Data: 2026-11-01
Origem: #709, fatia (d); plano aprovado pelo fundador por intermédio do orquestrador em 2026-10-31.

## Contexto

A barra de escrita da Room ganha "Write with AI": a pessoa pede que o rascunho seja corrigido, encurtado ou deixado mais formal, vê a sugestão e escolhe trocar ou descartar; nada é enviado sozinho. A reescrita tem de usar o modelo do workspace, como os agents. No staging, o workspace gera respostas pela assinatura conectada (ADR-0076), cuja credencial só vive no Run Worker, réplica única, com o refresh token girando num volume dele; a API não tem chave de provedor. O Run Worker não tem HTTP: fala-se com ele pelo Temporal, como a listagem de operações de uma Tool (ADR-0077). O rascunho é conteúdo da Room e não pode ir para log, telemetria nem histórico do Temporal.

## Decisão

- **Rota:** `POST /rooms/:roomId/draft-rewrites` com `{ text, style }` (`fix`, `shorten`, `formal`), até 20.000 caracteres; responde `{ text }`. Pede quem pode postar na Room (`canRewriteDraft`: membro ativo, Room não arquivada); quem não lê a Room recebe 404.
- **Limite:** 10 reescritas por pessoa por minuto, contadas no Valkey (`countInWindow`); a 11ª responde 429 `rate_limited` com `Retry-After`.
- **Modelo:** o rápido do catálogo do workspace (o primeiro com `mini` ou `luna` no id; senão o primeiro), pelos mesmos provedores dos agents, assinatura ou chave. Sem modelo, 503 `draft_rewrite_unavailable`; a barra mantém a ação e diz o motivo que a API deu, como nas outras falhas (a resposta não distingue a falta de modelo de uma falha passageira).
- **Caminho do conteúdo:** a API guarda o rascunho, o estilo e o modelo no Valkey por 2 minutos sob um id novo, numa chave presa ao workspace, à Room e à pessoa, e deixa uma marca vazia onde a reescrita vai; roda o workflow `draftRewriteWorkflow` na fila dos runs, só com os ids (workspace, Room, pessoa e pedido), e espera até 30 s. A activity tira o rascunho do Valkey (`GETDEL`), chama o mesmo `AgentRuntime` dos agents com uma instrução por estilo, sem tools, com 20 s para o modelo, e escreve a reescrita sobre a marca, só enquanto ela existe (`SET XX`): quando a API para de esperar e tira a marca, uma reescrita atrasada não fica no Valkey. A API a tira de lá e apaga o rascunho que tenha sobrado. Uma tentativa só: a pessoa pede de novo.
- **Falhas:** modelo que falha, que não responde a tempo, ou Temporal fora do ar viram 503 `draft_rewrite_unavailable`, com "Try again in a moment.".
- **Observabilidade (ADR-0014):** a linha "draft rewrite" leva a Room, o estilo e o resultado; o contador `agora.room.draft_rewrite.count` leva só o resultado. Nunca o rascunho nem a reescrita.

## Alternativas rejeitadas

- **Chave de provedor na API:** uma variável nova, e o staging, que usa a assinatura, ficaria sem a ação.
- **Rascunho como argumento do workflow:** o conteúdo ficaria no histórico do Temporal.
- **Credencial da assinatura também na API:** o refresh token gira e não pode ser usado por dois processos (ADR-0076).

## Consequências

- Cada clique custa um workflow e uma activity no Temporal Cloud, mais o tempo de a tarefa chegar ao worker, além do tempo do modelo.
- Com o Run Worker parado, a ação responde indisponível em até 30 s.
- O rascunho passa pelo Valkey por até 2 minutos; quem lê o Valkey de produção o vê nesse intervalo.

## Como é conferido

`can-rewrite-draft.unit.test.ts` (quem pode), `rewrite-draft.int.test.ts` (estilos, modelo escolhido, sem modelo, falha do modelo, dois workspaces, limite por pessoa, nada no log, nada no Valkey depois), `redis.int.test.ts` (guardar com prazo e tirar uma vez), `draft-rewrite.wf.test.ts` (workflow e activity reais: a reescrita vem do modelo do Run Worker e o histórico só tem ids) e `room-draft-rewrites.routes.int.test.ts` (respostas da rota e contagem).

## Quando rever

Se o volume de reescritas pesar no Temporal Cloud, se o Run Worker ganhar HTTP interno, ou se a API passar a ter a credencial do modelo.

## Em linguagem simples

Quando a pessoa pede para a IA melhorar o texto, o pedido vai ao mesmo lugar onde os agents chamam o modelo, levando só um número; o texto fica guardado por no máximo dois minutos num cache e some depois. Nada disso vai para os registros.
