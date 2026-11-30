# ADR-0169: A conversa pessoal pode ser aberta com um agent do catálogo, que a responde no lugar do Metis, e cada agent tem um público de conversa (todo o workspace ou pessoas e grupos escolhidos) decidido por `canTalkToAgent`

Status: proposta
Data: 2026-11-28
Origem: #1408. Fala do fundador de 2026-11-28, do cartão "Talks with" do agentes.chat: "Talks with" são as Rooms onde o agent está e "as pessoas que podem falar individualmente com o agente numa conversa" (chat pessoal), para o cenário de empresa em que pessoas com acessos diferentes usam o mesmo agent. Emenda o [ADR-0086](0086-chat-pessoal-em-conversas-de-tipo-pessoal-no-log-da-room-so-o-dono-le.md) na regra "agents do catálogo só respondem nas Rooms".

## Contexto

Até aqui, só o Metis respondia numa conversa pessoal (`canAgentAnswer`, ADR-0086), e "Ask Atlas: …" na busca da Work criava uma Room "Test Atlas" com o agent. Não havia conversa individual com um agent do catálogo nem lista de quem pode tê-la. Quem vê o agent fora das Rooms continua decidido pelas Collections dele (`canSeeAgent`, #945).

## Decisão

- **Conversa com um agent.** `POST /conversations` aceita `agentId` (contrato aditivo). A conversa guarda o agent em `room.agent_id` (anulável, chave estrangeira composta com o workspace, só em `kind = 'personal'`). Nela, a mensagem sem menção chama esse agent em vez do Metis, com a mesma fila de mensagens pendentes do ADR-0097, o mesmo buffer de resposta do ADR-0094 e a mesma janela de contexto. `canAgentAnswer` passa a aceitar, na conversa pessoal, o agent com que ela foi aberta. O que nos runs era "é o Metis?" e queria dizer "é conversa pessoal?" passa a perguntar pelo tipo da Room (`isPersonalConversation`, que vale também para a conversa apagada); as Skills de plataforma e a memória pessoal continuam só do Metis.
- **Sem Tools nem Collections ali, por enquanto.** O agent do catálogo responde com as instruções, o modelo e as Skills (o texto delas) da versão atual, sem Tool nenhuma: nem as dele, nem as que as Skills trazem, nem as do Metis (`runTools`). Como já estava para o Metis (#799), as Tools e Collections na conversa pessoal ficam para outra issue.
- **Público de conversa.** `agent.talk_audience` (`workspace`, o padrão, também para os agents que já existiam; ou `chosen`) e a tabela `agent_talker` (uma pessoa ou um grupo por linha, marcada como removida ao sair, ADR-0024), na Library, que é dona dos grupos (ADR-0105) e fica acima de rooms e agents. A decisão é de `canTalkToAgent` (`policy`): com `workspace`, qualquer pessoa do workspace; com `chosen`, a pessoa escolhida ou quem está num grupo escolhido enquanto estiver nele, e sempre quem gerencia o agent (`canManageAgents`), para ninguém se trancar fora do próprio agent. Ver o agent (`canSeeAgent`) é decidido à parte, e as duas valem.
- **Onde vale.** Abrir conversa com o agent (`startConversation`), a lista de agents para conversar (`GET /conversations/agents`, que alimenta o "Ask …" da busca), a lista de conversas (esconde as de um agent fora do público), abrir a conversa, escrever nela, retentar um run, e toda leitura da Room (`openRoomForReading`: eventos, `/realtime`, detalhe, arquivo citado). A leitura recebe da Library o verificador (`conversationTalk`), como já recebe `readableCollections`; sem ele, a conversa com agent responde como inexistente (falha fechada). O run confere de novo antes do modelo e no post (`runMayAnswer`): quem sai do público não recebe a resposta que estava sendo gerada. Quem está fora recebe 404, como para um agent ou uma conversa que não existe.
- **Novo acesso.** Voltar ao público ou ao grupo devolve a conversa já existente, o histórico e as respostas: nada é apagado ao sair.
- **Quem muda.** `GET /agents/:agentId/talk-audience` para quem vê o agent; `PUT` para quem gerencia o agent, com pessoas e grupos do workspace (outro workspace é 422, como algo que sumiu). A página do agent mostra "Who can talk to this agent" (as Rooms continuam em "Used by"). O público não é versionado: é acesso, não configuração, e vale na hora para as conversas abertas.
- **Nas Rooms, nada muda.** Quem está na Room fala com os agents da Room; restringir quem menciona o agent numa Room fica fora.

## Alternativas rejeitadas

- **Aplicar o público ao "Try"/"Ask" que cria a Room "Test Atlas":** mexeria nas Rooms, que a issue manda não mudar, e não daria uma conversa individual de verdade.
- **Público dentro da versão do agent:** uma restrição esperaria a próxima versão para valer e voltaria a uma versão antiga ao restaurar; é acesso, como a Governance.
- **Guardar o público em `agents`, com a chave do grupo:** `agents` não pode importar a Library, dona dos grupos; a tabela fica com quem tem os grupos.
- **Checar o público dentro de `requireRoomAccess`:** é síncrono na decisão e lido em lote pelo fanout de follows; a leitura de Room (`openRoomForReading`) é o ponto único de toda leitura e já recebe capacidades da Library.

## Consequências e riscos

- Um follow aberto antes da revogação continua recebendo o que a própria pessoa escreveu até cair; a reconexão é recusada, e o agent não responde mais (`runMayAnswer`).
- A página da lista de conversas pode vir menor que o limite quando esconde conversas de agents fora do público; `next` continua dizendo se há mais.
- O nome do agent na conversa vem da lista de agents para conversar; uma conversa aberta por endereço, fora da primeira página da lista, mostra "the agent" até a lista chegar.
- Reabre esta decisão: Tools e Collections do agent na conversa pessoal, público por papel do workspace, ou restringir menções nas Rooms.

## Como é conferido

`packages/domain/src/modules/policy/can-talk-to-agent.unit.test.ts` e `can-run-answer-for.unit.test.ts`; `packages/domain/src/modules/runs/agent-conversation.int.test.ts` (público todos e escolhido, grupo entrando e saindo, revogação com run em andamento e no post, novo acesso, conversa só do dono, leitura sem o verificador fechada, agent sem Tool nem a da Skill, dois workspaces); `apps/api/src/routes/conversations.routes.int.test.ts` (404 em abrir, escrever, detalhe, eventos e `/realtime`, lista e novo acesso); `packages/contracts/src/conversations.unit.test.ts` e `agents.unit.test.ts`; `apps/web/src/components/agora/agent-talk-audience.test.tsx`, `conversation-home.test.tsx` e `agent-page.test.tsx`; `packages/domain/src/platform/db/migrate.int.test.ts`.
