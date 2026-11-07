# ADR-0106: Fora das Rooms, o agent só aparece para quem lê todo o conhecimento dele

Status: proposta
Data: 2026-11-07
Origem: #945, decisões do fundador de 2026-11-07, seguindo a Dust ("The space(s) used by an agent determines who can see and use the agent")
Emenda: ADR-0082, só o trecho do catálogo ("Quem não lê alguma vê o agent no catálogo com 'Needs access you don't have'")

## Contexto

O ADR-0082 pôs o conhecimento nos agents e deixou o catálogo mostrar a todos os agents do workspace, com o aviso "Needs access you don't have" para quem não lê alguma Collection deles. O fundador decidiu que um agent com Collection restrita só existe, fora das Rooms, para quem a lê: o "Assistente de RH" que usa People não aparece para quem está fora de People. A #760 já previa a mesma regra para usar o agent no chat pessoal.

## Decisão

- **Uma regra só:** `canSeeAgent` no módulo `policy`, que é a regra da #760: a pessoa está no workspace e `missingCollections` das Collections ativas da versão atual do agent é vazio. O Owner vê todos; Collection aberta (ADR-0101) não esconde ninguém; agent sem Collection restrita aparece para todos.
- **Onde vale:** a lista de Agents (e o que a lê: seletores e busca do catálogo), o endereço direto (`GET /agents/:agentId` e `GET /agents/:agentId/rooms`, 404 para quem não vê; editar, arquivar e restaurar respondem 404 a quem nem vê nem gerencia o agent), a entrada numa Room (quem adiciona um agent que não vê recebe `agent_not_found`) e a prévia da entrada (`GET /rooms/:roomId/agents/:agentId/entry`).
- **Leitura na hora:** a regra lê os grants a cada pedido; perder o acesso some com o agent na leitura seguinte, sem evento.
- **Nas Rooms, nada muda:** o ADR-0082 continua decidindo entrada, suspensão e retorno. O agent suspenso aparece pelo nome, como "Unavailable in this Room", e o painel nomeia só as Collections que quem olha lê.
- **Antes de adicionar:** ao escolher um agent que traz Collections, a web pede a prévia e, se algum membro ativo não as lê, avisa quem e o quê (nomes só do que o admin lê) e não o escolhe. A entrada continua recusada por `members_without_access` quando o acesso muda entre a prévia e a confirmação.

## Alternativas rejeitadas

- **Manter o agent visível com "Needs access you don't have":** é o que o fundador quis mudar; expõe nome e descrição de um agent ligado a conhecimento restrito.
- **Uma regra para o catálogo e outra para o chat pessoal:** duas respostas para a mesma pergunta; a #760 e a #945 passam a usar `canSeeAgent`.
- **Esconder o agent suspenso dentro da Room:** a Room mostraria menções e eventos de um agent "inexistente"; o fundador pediu que ele fique visível pelo nome.

## Consequências

- O pedido de acesso pela página do agent deixa de ser alcançável por quem não o vê; quem está numa Room com o agent suspenso continua pedindo pelo painel da Room (`POST /agents/:agentId/access-requests`, que segue sem a regra de visibilidade).
- Quem gerencia o agent (o Owner, o criador) continua arquivando e restaurando por id mesmo sem vê-lo; editar o conhecimento segue exigindo `canEditAgentKnowledge`.

## Como é conferido

`policy/can-see-agent.unit.test.ts`; `agents/agent-visibility.int.test.ts` (dois workspaces, Owner, membro de People e membro fora dele; perder o acesso some na leitura seguinte); `library/preview-room-agent-entry.int.test.ts`; `library/agent-room-knowledge.int.test.ts`; `room-agents.routes.int.test.ts` e `agents.routes.int.test.ts`; na web, `room-agent-knowledge.test.tsx` e `room-agent-suspension.test.tsx`.

## Quando rever

Se clientes pedirem descobrir agents que ainda não podem usar (um catálogo com pedido de acesso), ou quando entrarem grupos.

## Em linguagem simples

Um agent que usa uma Collection restrita só aparece para quem pode ler essa Collection; o Owner vê todos. Numa Room, as regras não mudam: se alguém da Room não lê o que o agent sabe, ele fica indisponível ali, mas continua com o nome à vista. Antes de pôr um agent numa Room, quem adiciona já vê quem ficaria de fora.
