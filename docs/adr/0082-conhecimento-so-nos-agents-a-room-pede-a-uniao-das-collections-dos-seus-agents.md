# ADR-0082: O conhecimento fica só nos agents: a agent version tem Collections, a Room não escolhe nenhuma e pede a união das Collections dos seus agents ativos, e o agent só entra, e só segue ativo, onde todos os membros as leem

Status: aceita (2026-10-31)
Data: 2026-10-31
Origem: decisão do fundador de 2026-10-31, na conversa com o orquestrador ("pense em redundância e em como isso pode ficar confuso; acho melhor manter essa lógica apenas nos agents; não faz sentido a Room ter uma própria"), sobre a investigação `discovery-knowledge-and-assistant` (opção O2, ajustada pelo fundador). Emenda o ADR-0047, o ADR-0048, o ADR-0053, o ADR-0054, o ADR-0059, o ADR-0060, o ADR-0064 e o ADR-0080.

## Contexto

Até aqui, o admin da Room escolhia as Collections da Room (ADR-0047), e só elas alimentavam a busca do agent ali (ADR-0048, ADR-0059). O agent não tinha conhecimento próprio, e as Collections de uma Skill não concediam nada (ADR-0080). O fundador quer o conhecimento no agent, e só nele: a convivência de Collections da Room e do agent seria redundante e confusa. O épico 3 garantiu que toda pessoa ativa na Room lê todas as Collections da Room (ADR-0053, ADR-0054, ADR-0056); essa garantia continua sendo o que impede uma resposta de mostrar a alguém o que ele não pode ler.

## Decisão

- **Collections na agent version.** Tabela `agent_version_collection` no módulo `library`, só de inserção (um trigger recusa update e delete), com chave estrangeira composta com o workspace, como a `agent_version_tool` (ADR-0064), e pelo mesmo motivo de morar na Library: o módulo `agents` declara a interface `AgentCollections`, e a Library a implementa. `collectionIds` no corpo do agent segue a regra de `toolIds`: ausente, mantém; vazio, tira todas; uma Collection que não é ativa do workspace recusa o pedido inteiro com 422 `validation_failed`. Mudar as Collections grava uma versão nova.
- **Quem escolhe.** Editar o conhecimento exige `canManageAgents` e ler cada Collection da versão atual e da nova (`canEditAgentKnowledge`, sobre `canSeeCollection`). Quem não lê alguma vê o agent no catálogo com "Needs access you don't have", sem o nome das Collections que não vê (a regra do 404), e não salva.
- **A Room não escolhe Collections.** As Collections da Room passam a ser a união das Collections das versões atuais dos agents **ativos** na Room. `linkCollection`, `unlinkCollection`, `listLinkableCollections`, `canLinkCollection`, `canManageRoomCollections` e as rotas de vínculo saem. `room_collection` continua a ser a lista materializada, com a coluna nova `agent_id` (o agent que trouxe a Collection), obrigatória nas linhas novas, e o índice único "enquanto ativo" passa a (Room, Collection, agent): a mesma Collection pode estar na Room por dois agents, e sair por um não a tira pelo outro.
- **Agent entra na Room.** `addRoomAgent` passa por `canAddAgentToRoom`: admin ativo (`canManageRoomAgents`) e `canChangeRoomPermissions` para as Collections do agent que a Room ainda não tem. Quem falta é recusado com `members_without_access`, com `userIds` e, agora, `collections`, e nada é gravado. Aceito, o `agent.added` e um `collection.added` por Collection nova, com `agentId` no payload, entram na mesma transação, sob as travas do ADR-0026 (workspace, Room, Collections em ordem de id); cada `collection.*` sobe a versão das permissões, como antes. Remover o agent grava `collection.removed` só das linhas dele.
- **Agent muda de conhecimento.** A edição nunca é recusada por causa de uma Room. Na mesma transação, em cada Room em que o agent está ativo (travadas em ordem de id): a Collection que saiu gera `collection.removed`; se todos os membros ativos leem as novas, cada uma gera `collection.added`; se algum não lê, o agent é **suspenso naquela Room**: `room_agent.status = 'suspended'`, evento `agent.suspended` (payload: agent, nome, as Collections que faltam e quem não as lê) e `collection.removed` de todas as linhas dele ali.
- **Agent suspenso.** Não é mencionado (a mensagem é recusada inteira, como com o agent arquivado), não entra em run novo, e o run dele em andamento termina sem postar: a versão das permissões mudou, e a refeitura não acha o agent ativo. As Collections dele não contam para o requisito de entrada. Ele volta (`agent.reinstated` e `collection.added` de todas as Collections dele) na transação que tornar verdade que todos os membros ativos leem todas elas: a concessão de um grant (a mesma transação do ADR-0054, que passa a travar também as Rooms com agent suspenso por aquela Collection), a saída de um membro e a edição seguinte do agent. O pedido de acesso (`requestAccess`, ADR-0053) passa a aceitar as Collections que faltam a um agent suspenso.
- **Pessoa entra ou perde acesso: as regras do épico 3, sem mudança.** O requisito de entrada é o das linhas ativas de `room_collection` mais o P9, agora contado por agent: uma Collection que saiu continua no requisito se **o agent que a trouxe** postou uma resposta enquanto ela estava lá (para as linhas antigas, sem agent, qualquer resposta de agent, como antes). Quem perde o grant é suspenso nas Rooms cujo requisito o pede (ADR-0054); na Room padrão, quem não lê o requisito entra suspenso (P7).
- **Busca e gate por agent.** O run do agent X busca só nas linhas ativas da Room com `agent_id` = X (`readRoomSearchScope` recebe o agent). O G1 continua aceitando no contexto o que tem origem em qualquer Collection da Room; o G2 e o G4 conferem a busca e as citações contra as Collections de X na Room. Um agent nunca busca no que outro trouxe.
- **Tools (emenda do ADR-0064).** `canUseToolInRoom`: o público é o Workspace ou uma Collection do próprio agent, e o agent está ativo na Room.
- **Skills (emenda do ADR-0080).** A Skill deixa de ter Collections: é nome, descrição, "quando usar", instruções e, opcionalmente, Tools. `collectionIds` sai do contrato da Skill e do editor; `skill_version_collection` deixa de receber linhas e de ser lida (as antigas ficam, ADR-0024); a versão seguinte da Skill nasce sem elas, e o run não as nomeia mais.
- **Library.** Remover uma Collection é recusado também quando a versão atual de um agent a usa: `collection_in_use` ganha `agentCount`. A Collection mostra "Used by" com os agents e as Rooms.
- **Chat pessoal.** Usar um agent no chat pessoal exige ler todas as Collections dele.
- **Migração do que existe: retirar sem aviso.** Ainda não há clientes (decisão do fundador de 2026-10-31: "não temos usuários ainda, pode fazer as migrações sem avisos, faça funcionar"). Um comando único (`library:retire-room-collections`, idempotente) grava, para cada linha ativa de `room_collection` sem agent, `collection.removed` com autor `system` e `reason: "knowledge_moved_to_agents"` no payload, sob a trava da Room. O evento continua sendo gravado porque só `appendEvent` muda a Room e cada `collection.*` sobe a versão das permissões; o P9 continua valendo para o que já foi usado em respostas, então ninguém é suspenso nem perde acesso por isso. A linha do tempo não mostra esses eventos (a web ignora `collection.removed` com esse `reason`), e o painel da Room não avisa nada ao admin. Não convertemos as Collections da Room em Collections dos agents dela.
- **O painel de Collections da Room** vira "Knowledge", só de leitura: as Collections de cada agent ativo, os agents suspensos com quem não lê o quê e "Request access", e o requisito de entrada. Não há "Add" nem "Remove".
- **Observabilidade (ADR-0014).** As linhas de log e o contador `agora.library.room_collection.change` ganham o resultado `agent_suspended` e `agent_reinstated`; nunca o nome de Collection, agent ou pessoa.

## Alternativas rejeitadas

- **Collections da Room e do agent juntas (O2 da investigação):** dois lugares para a mesma coisa; o admin teria que entender duas origens e o "pendente" por Collection. O fundador recusou.
- **A Room continuar escolhendo, e o agent só declarar (K1):** o agent fica vazio fora da Room e no chat pessoal.
- **O agent levar o acesso com o consentimento de quem o menciona (o "Run agent" dos Pods da Dust):** quebra a garantia do épico 3 a cada menção, e a resposta chega a todos sem revisão.
- **Recusar a edição do agent quando uma Room não aceita a Collection nova:** uma Room passaria a travar quem edita o agent.
- **Aplicar a edição em parte, com a Collection "pendente" naquela Room:** o agent ficaria meio equipado, respondendo sem parte do que quem o editou escolheu, sem ninguém notar.
- **Converter as Collections da Room em Collections dos agents dela:** o agent está em outras Rooms, onde a Collection nova o suspenderia; e a Room com dois agents daria a ambos o que o admin escolheu para um.
- **Manter as Collections da Skill, agora concedendo:** a edição de uma Skill suspenderia agents em Rooms que ninguém editou; sem conceder, a Collection fica declarada e inútil, a confusão que o fundador quer tirar.
- **Um agent buscar também no que outro trouxe:** não vaza, porque todos leem, mas tira o foco e faz a resposta depender de quem mais está na Room.

## Consequências

- Mais fácil: um lugar para o conhecimento; o agent responde com o mesmo conhecimento em toda Room e no chat pessoal; a garantia do épico 3 vale sem regra nova.
- Mais difícil: adicionar um agent pode ser recusado; editar um agent escreve em várias Rooms e pode suspendê-lo em algumas; a concessão de um grant passa a olhar também os agents suspensos. Um agent com Collection restrita na Room padrão faz quem entra sem ler entrar suspenso (P7).
- O que o admin escolheu como Collection da Room sai dela na migração, sem aviso na conversa nem no painel; quem quiser o mesmo efeito põe as Collections no agent.
- Proibido: gravar `room_collection` sem `agent_id` ou fora da transação do `agent.added`, do `agent.removed`, da edição do agent, da suspensão ou do retorno; um agent buscar no que outro trouxe; pôr um agent numa Room sem `canAddAgentToRoom`; deixar um agent ativo numa Room com membro ativo que não lê uma Collection dele.

## Como é conferido

Ainda não está no código; entra pelas fatias de `slices-knowledge-metis` (K1 a K6). Os testes previstos:

- `policy/can-add-agent-to-room.unit.test.ts` e `can-edit-agent-knowledge.unit.test.ts`, com a propriedade "depois de qualquer entrada, edição ou retorno aceitos, nenhum membro ativo deixa de ler uma Collection de um agent ativo".
- `library/agent-knowledge.int.test.ts`: versão nova com as Collections; recusa sem gravar; suspensão e retorno do agent, com barreira contra a concessão e a retirada de um grant; dois workspaces; `collection_in_use` com `agentCount`; o comando de migração, duas vezes, sem linha visível na conversa.
- `runs/run-agent-knowledge.int.test.ts`: o agent não busca no que outro trouxe; a Tool com público numa Collection do agent; o run do agent suspenso no meio não posta.

## Quando rever

Se clientes pedirem agent com conhecimento restrito em Rooms onde nem todos o leem (a exceção com consentimento, com ADR próprio), se a edição de um agent em muitas Rooms aparecer no tempo da edição, ou se a Room padrão encher de membros suspensos por um agent.

## Em linguagem simples

O conhecimento agora mora só nos agents: quem edita um agent escolhe as Collections dele, e a Room deixa de ter uma lista própria. O que uma Room sabe é a soma do que os seus agents sabem. Para não mostrar a ninguém o que ele não pode ler, um agent só entra numa Room se todas as pessoas dela leem as Collections dele; se alguém não lê, o sistema diz quem e oferece pedir acesso. Se o agent ganha uma Collection que alguém da Room não lê, ele fica suspenso só ali até essa pessoa ganhar acesso. As Collections que os admins tinham posto nas Rooms saem delas, sem aviso, porque ainda não há clientes, e as Skills deixam de ter Collections.
