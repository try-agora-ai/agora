# ADR-0102: a reação do agent passa pelo mesmo gate da resposta

Status: proposta
Data: 2026-11-06
Origem: #876, segunda parte; complementa ADR-0100

## Contexto

Um agent mencionado, ou o Metis numa conversa pessoal, pode fechar socialmente uma conversa com 👍, 🙏, 🎉 ou 👋, sem escrever uma resposta. O run continua sujeito à versão de permissões, à participação e à idempotência. A projeção de pessoas do ADR-0100 tem FK para pessoa; atribuir a reação ao solicitante faria a interface mentir sobre quem reagiu.

## Decisão

- A instrução de geração define uma resposta final exclusivamente com um dos quatro emojis como intenção de reação à mensagem que disparou o run. Só fechamento social permite essa forma; tarefa, pergunta substantiva, pergunta anterior do próprio agent e aprovação pendente exigem resposta normal. A classificação semântica cabe ao modelo, como a decisão do conteúdo de qualquer resposta.
- `postRunReply` conserva a escrita e a transição para `done` no mesmo commit, pelo mesmo `checkBeforePost`. Sob o lock da Room, a intenção vira `reaction.changed`, com autor agent, alvo no `triggerSeq` e o mesmo `replyEventId`. Um retry conserva o evento já escrito, inclusive sob concorrência. Cancelamento continua publicando texto parcial, sem conversão para reação.
- Uma aprovação pendente impede a conversão. A pergunta identificada por `?` na última mensagem do próprio agent também a impede, mesmo quando essa pergunta é posterior à mensagem pendente que disparou o run pessoal (ADR-0097); a instrução ao modelo cobre perguntas formuladas sem esse sinal. Nesses casos a resposta textual permanece. Esta primeira fatia só escolhe a mensagem que disparou o run; pendentes de conversa pessoal seguem o encadeamento de runs existente.
- A foto atual mantém a projeção de pessoas e deriva do log a última reação de cada agent por mensagem, limitada aos alvos pedidos e ao workspace/conversa. Ambas as leituras e o cursor usam a transação repeatable-read existente. Não há migration nem projeção que atribua ao solicitante a escolha de um agent.
- O contrato cresce com autoria agent no evento e `agentId` na variante da foto. A web usa o id de pessoa ou de agent como chave e mostra o nome correto. A reação usa o SSE existente, sem mensagem vazia, novo run ou aviso de menção ao solicitante. O aviso de trabalho apenas limpa o indicador de atividade.
- Reações de agents são conteúdo do log, sem emoji na telemetria. A exclusão física do log das conversas pessoais, quando implementada na #808, inclui essas reações sem outra FK.

## Alternativas rejeitadas

- **Novo escritor de eventos de agent:** ampliaria a superfície que precisa provar o gate e alteraria a guarda de arquitetura.
- **Usar o solicitante como autor na projeção de pessoas:** falsificaria a autoria.
- **Migration para uma projeção polimórfica nesta fatia:** desnecessária para a reação esparsa; a derivação reaproveita o log e as permissões existentes.
- **Publicar emoji e depois reagir:** criaria duas saídas e não encerraria só com reação.

## Consequências

A geração e o worker preservam o formato de resposta e o histórico Temporal. O sinal de reação depende da instrução do modelo; não há classificador determinístico de intenção social. A leitura da foto faz uma consulta adicional ao log da conversa para os alvos pedidos. Se o volume pedir um índice/projeção próprios, a evolução fica explícita numa nova decisão.

## Como é conferido

`agent-reactions.int.test.ts`, os testes de publicação e geração, o contrato de reações, a rota e a projeção/componente web conferem conclusão, autoria, releitura, paleta, idempotência, pergunta anterior, aprovação pendente, cancelamento e dois workspaces. `only-check-before-post.unit.test.ts` permanece intocado. A jornada pontual mostra a reação para duas pessoas, após reload, em 320 e 1440 px e nos dois temas.

## Quando rever

Quando o agent puder reagir e responder, escolher outra mensagem pendente, reagir proativamente ou quando o volume tornar a consulta ao log insuficiente.

## Em linguagem simples

O agent pode encerrar um agradecimento ou cumprimento com uma reação embaixo da mensagem. Essa escolha passa pelas mesmas verificações de uma resposta e termina o trabalho normalmente. A interface mostra que foi o agent quem reagiu, inclusive depois de recarregar a conversa.
