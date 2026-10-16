# O app comparado com o agora-prototype

Consulta e capturas: **2026-10-16**. Origem: [issue #171](https://github.com/try-agora-ai/agora/issues/171), do épico #83. Comparados:

- **Protótipo:** `projeto-cortex/agora-prototype`, commit `25b2035` (2026-10-11), servido pelo build de produção (`npm run preview`; o `dist/` é mais novo que todo o `src/`).
- **App:** `development` em `741006f`, com `NODE_ENV=development DEV_SIGN_IN=true bun run dev` e "Sign in as…" (#133, ADR-0027). Pessoas do seed: Ana Lima (Owner da Acme), Bruno Costa (member da Acme). Para ter uma Room com duas pessoas, o Bruno adicionou a Ana à Room "Design review".

As duas janelas são de 1440 × 900. As capturas estão no commit [`5329abb`](https://github.com/try-agora-ai/agora/tree/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171) e saem da árvore no commit seguinte, como nos pull requests de design. Os links abaixo apontam para esse commit. Nada aqui foi publicado como issue: a proposta da seção 4 espera o "sim" do fundador.

## Resposta curta

O app está **à frente** do protótipo em tudo o que é real: entrada, convites, Manage → Members, papéis na Room, faixa de conexão, presença, "digitando" e linhas de sistema. O protótipo nunca teve nada disso.

O app está **atrás** em três frentes:

1. **O que o épico 1 ainda vai entregar e a demonstração (#23) precisa.** É o que falta de mais valor:
   - Agents na Room: a seção "Agents" do painel Members, "Add agent" e a lista de menção;
   - a mensagem de agent, a linha "working", o painel Activity e a falha do run;
   - o Owner vendo todas as Rooms.

   Cada um já tem issue (#17, #18–#20, #21). O agent trabalhando e a mensagem de agent já têm design aprovado no Figma (#103 e #111) e só faltam passar para o pen.dev (ADR-0028); o que ainda não tem desenho é pouco e está na proposta A.
2. **O acabamento dos componentes que existem.** Faltam:
   - o separador de dia;
   - o estado vazio da Room com os rostos;
   - o link "Skip to conversation";
   - o menu do perfil;
   - o desenho aprovado de Library → Agents.

   As issues #88–#95 cobrem parte disso, mas foram escritas para o fluxo do Figma, que o ADR-0028 trocou pelo pen.dev para telas novas.
3. **O que é de outros épicos, de propósito.** O app ainda não tem, porque a etapa não pede:
   - Metis e chats pessoais (#5);
   - Skills, Collections, Connections e Tools (#2, #4);
   - sources e skills nas respostas (#2);
   - Room context (#2, #3).

   Triggers não tem épico nem termo no glossário: é pergunta para o fundador.

## 1. Telas

Legenda da coluna "De propósito?":

- **sim**: a decisão está citada;
- **adiado**: a tela é de um épico posterior;
- **não**: o app ainda não tem e nenhuma decisão o deixou de fora;
- **app à frente**: o protótipo não tem.

| Tela | Protótipo | App | Diferença | De propósito? | Recomendação |
| --- | --- | --- | --- | --- | --- |
| Entrada | Não existe (cenário de criador autorizado, sem login) | `SignIn`: Google, Microsoft, link por email, estados "Check your email", link vencido e erro; "Sign in as…" no dev ([app](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/sign-in.png)) | App à frente | sim: ADR-0020, ADR-0027, `design/123-members/sign-in.pen` | Seguir a #170 (marca na entrada). Nada a trazer do protótipo |
| Convite e primeiro acesso | Não existe | `AcceptInvite` com todos os estados ([sem token](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/accept-invite-invalid.png)) e `CreateWorkspace` (sem captura: o seed não tem pessoa sem workspace) | App à frente | sim: ADR-0026, ADR-0029, `design/123-members/accept-invite.pen` | Seguir a #170 |
| Work sem Room aberta | Não existe: abre direto na Room "Product Launch" | "Choose a Room" com "New room" ([app](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/work-choose-room.png)); reabre a última Room (#108) | App à frente | sim: #108 | Manter |
| Room com conversa | Separador "Today"; balão com autor, badge "Agent" e versão; respostas de agent com "n sources" e "n skills"; header com Members, Context e Metis ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/room.png)) | Balão com autor (só nos outros), sem horário nem separador de dia; linhas de sistema; header com renomear e Members ([app, duas pessoas](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/room-two-people.png)) | Falta o separador de dia. Falta a mensagem de agent. Horário e agrupamento das mensagens seguidas não são diferença: o protótipo também não os tem (`MessageBubble` sem horário, e cada mensagem traz o próprio autor) | separador: não; agent: adiado para #18/#19, com design aprovado na #111 (`Conversation / Message bubble`, `Actor=Agent`) | Separador: completar a #92. Mensagem de agent: proposta A da seção 4 |
| Room vazia | `RoomPeople` (rostos com "+n"), "A space to work together", convite a mencionar o agent ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/room-empty.png)) | "This is the start of {Room}", "Add people" e "Add agent" (desabilitado até a #17) ([app](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/room-empty.png)) | Texto e ilustração diferentes; o app dá ações, o protótipo mostra quem está | não | Manter as ações do app e acrescentar o grupo de pessoas: #95 |
| Room inexistente ou sem acesso | Não existe | "Room not found" ([app](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/room-not-found.png)) | App à frente | sim: regra do 404 em `AGENTS.md` | Manter |
| Painel Members | "n people · n agents"; People com Owner/Member; seção Agents com "Add agent" e ⓘ; nota de acesso às sources ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/room-members.png)) | People com presença, papel Admin/Member e menu por linha (promover, remover, sair) ([app](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/room-members.png)) | Falta a seção Agents e o resumo de contagem. O protótipo chama o papel da Room de "Owner"; o app usa Admin | Agents: adiado para #17. "Owner" na Room: sim, o glossário reserva Owner para o workspace | Seção Agents na #17. O resumo "n people · n agents" entra na proposta A. A nota de acesso fica para o épico 3 |
| Add people | Diálogo com "Name or email", botão sempre desabilitado ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/room-add-people.png)) | Diálogo com busca e lista de pessoas do workspace com seleção múltipla ([app](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/room-add-people.png)) | App à frente | sim: #14, `design/members-panel` | Manter |
| Add agent (na Room) | Busca de agents do workspace com "Add" ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/room-add-agent.png)) | Botão desabilitado | Falta | adiado: #17 | #17 |
| Lista de menção | Popover "Agents in this Room": busca "Name or function…", linha com ⓘ, rodapé "View Room members" ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/composer-mention.png)) | Não existe | Falta | adiado: #17 e #94 | #17 já descreve a lista com os mesmos textos; a #94 vira o componente dela (seção 3) |
| Agent respondendo | "{Agent} is preparing a response…" na conversa e ponto pulsante na Room da lista ([protótipo, resposta](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/room-agent-replied.png)) | Não existe | Falta | adiado: #18, #19, #20; o glossário fixa "… is writing…" para o gate e "working" para o agent em run. O desenho já foi aprovado na #103: uma `Conversation / Working line` só, no fim da conversa, e o painel Activity. O balão "preparing a response" do protótipo foi recusado lá ("já parece que ele respondeu") | Seguir a #103 no código (#19, #20). Passar o desenho para o pen.dev: proposta A |
| Renomear e criar Room | Não existe | Diálogos "Rename Room" e "New room" ([renomear](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/room-rename.png), [criar](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/new-room.png)) | App à frente | sim: #11, #115 | Manter |
| Room context | Painel com Sources · n e Skills · n ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/room-context.png)); popover de evidência na mensagem ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/message-sources.png)) | Não existe | Falta | adiado: épico 2 (Library na Room), épico 3 (permissões) | Nada agora |
| Metis (painel lateral) | Aberto por padrão em Rooms, Library e Manage, com histórico e "Open chat in Work" ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/room.png)) | Não existe | Falta | adiado: épico 5 (Metis); #23 diz que o agent pessoal não faz parte da etapa | Nada agora |
| Chats pessoais | Grupo "Chats" na sidebar, "New private chat", conversa com o Metis e agents ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/personal-chat.png)) | Não existe | Falta | adiado: épico 5; o glossário chama de "chat pessoal" e manda não usar o nome do protótipo | Nada agora. No épico 5, a interface segue o glossário, não o rótulo do protótipo |
| Busca em Work | Campo "Search Work…", resultados por Rooms, Chats e Messages ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/work-search.png)) | Não existe | Falta | não: sem issue | Pergunta ao fundador (seção 5). Precisa de backend de busca; fora do épico 1 |
| Library → Agents | Página com cabeçalho e descrição, "New agent ▾" (From scratch / With Metis), Workspace/Archived, busca, linha que leva ao perfil, contador ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/library-agents-no-panel.png)) | Workspace/Archived, busca, linha com Edit e Archive à vista, "New agent" ([vazio](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/library.png), [com Atlas](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/library-agents.png)) | Falta a descrição da página, o contador e o "With Metis". As ações ficam na linha e não no perfil | Sem design aprovado, por decisão do fundador de 2026-10-15 (`agent-catalog.tsx`); "With Metis" é do épico 5 | Proposta B |
| Perfil do agent | Página com "Chat with X", Skills, Tools e Knowledge, "Edit agent", menu ⋯ ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/library-agent-profile.png)) | Sheet lateral com Model, versão, quem criou e quem editou por último ([app](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/library-agent-card.png)) | Página × Sheet. O app mostra o Model; o protótipo, conhecimento e capacidades | Model: sim (#16, glossário "modelo"). Página × Sheet: não | Proposta B decide página ou Sheet. Knowledge e capacidades ficam para o épico 2 |
| Criar e editar agent | "Agent studio" em tela cheia: Instructions, Knowledge, Capabilities, Details, Availability ("Only me" / Workspace), painel "Test agent", revisão "What changed" ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/library-agent-studio.png)) | Diálogo com Name, Description, Instructions e Model ([app](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/library-new-agent.png)) | O app tem só os campos da agent version | Campos: sim (#16, glossário "agent version"). Teste e revisão: não | Proposta B só para o que o épico 1 tem. "Only me" é pergunta de produto (seção 5) |
| Restaurar agent com nome tomado | Não existe: restaurar no protótipo só tira o "Archived" | Diálogo "Choose a new name" ("Another agent took the name … while this one was archived."), com Name e "Restore" (`restore-name-dialog.tsx`; sem captura: pede dois agents com o mesmo nome, um arquivado) | App à frente | sim: #16 (nome único no workspace; restaurar volta o agent às mesmas Rooms) | Manter. Entra no desenho da proposta B, com o resto de Library → Agents |
| Library → Skills, Collections, Connections, Tools | Fluxos locais completos ([Skills](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/library-skills.png), [Collections](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/library-collections.png), [Collection](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/library-collection.png), [Connections](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/library-connections.png), [Tools](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/library-tools.png)) | A Library só tem Agents | Falta | adiado: épico 2 (Skills, Collections, Connections), épico 4 (Tools) | Nada agora. A navegação da Library ganha os itens com cada épico |
| Detalhe de source | Página aberta de uma Collection: "Back to …", título e origem, status, "Settings" (website), "Retry" (falhou), "Download"; abas Preview (ou Pages), Access e Used by (agents que a selecionam, direto ou por Skill, e Rooms da Collection); "Remove from collection" com confirmação que lista os agents afetados; estados "Waiting to process", "Preparing your content", "Processing could not finish", "Content is unavailable" e "This content is restricted" (`source-detail.tsx`, `source-access.tsx`; sem captura) | Não existe | Falta | adiado: épico 2 (Collections e sources); o acesso por Collection, épico 3 | Nada agora. No épico 2, o desenho parte do glossário ("source", "Collection"), não dos rótulos do protótipo |
| Editar e revisar Skill | Perfil da Skill com abas Info (When to use, Instructions, Knowledge, Tools, conteúdo importado) e "Used by · n"; menu de edição manual ou com Metis; diálogo "Create skill"/"Edit skill" (Name, Description, When to use, Instructions, Knowledge e Tools por seletor); revisão "Review skill"/"Review skill changes" com "Who is affected" e "What changed" (antes e depois, adicionados e removidos), conflito de edição e "Update skill"; "Import skill" de SKILL.md ou ZIP; "Archive skill" com os agents que precisam de revisão (`skills-library.tsx`, `skill-import.tsx`, `configuration-changes.tsx`; sem captura) | Não existe | Falta | adiado: épico 2 (Skills); "With Metis", épico 5 | Nada agora. A revisão "What changed" vale como referência para a edição de agent (proposta B), se o fundador quiser revisão antes de salvar uma agent version |
| Configurar Connection | Diálogo da Connection com abas Connection (status, quem gerencia, última sincronização, "Sync now"), Content (árvore do que sincronizar, com busca e o resumo "n added · n removed") e Used by (Collections); estados desconectado e com erro com "Reconnect"; "Disconnect" com as Collections afetadas; "Add connection" com o catálogo de provedores e "Connect demo workspace" (`connections-library.tsx`, `setup-catalog.tsx`; sem captura) | Não existe | Falta | adiado: épico 2 (Connections) | Nada agora. A conexão de verdade usa o cofre de credenciais (`rust/`) e o OAuth do provedor, que o protótipo simula com um nome de conta |
| Library → Triggers | Agendamento e "New source ready" ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/library-triggers.png)) | Não existe | Falta | não: sem épico e sem termo no glossário | Pergunta ao fundador (seção 5) |
| Manage | People, Settings e Usage como páginas de navegação sem conteúdo ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/manage.png)) | Members funcional: pessoas, papéis, "Can create agents", convites, menus ([app](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/manage.png), [convite](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/manage-invite.png), [menu](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/app/manage-member-menu.png)) | App à frente. O glossário prevê ainda "All rooms", "Access log" e "Runs" | sim: #10, #123; o resto é #21 e #22 | Seguir #21 e #22 |
| Galeria `/components` | Página com os componentes e seus estados ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/components-gallery.png)) | Não existe | Falta | sim, em parte: ADR-0028 faz da biblioteca do pen.dev a referência dos componentes | Pergunta ao fundador (seção 5) |

## 2. Componentes

| Componente | Protótipo | App | Diferença | De propósito? | Recomendação |
| --- | --- | --- | --- | --- | --- |
| Sidebar: abas de área | Work, Library, Manage; rótulo só na ativa | Igual; Manage só para Owner | Igual, com a regra de papel | sim: glossário "Manage" | Manter |
| Sidebar: workspace | Seletor "Switch workspace" com "Add workspace" ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/workspace-switcher.png)) | Bloco fixo com o nome do workspace | Falta a troca e a criação de outro workspace | não decidido | Pergunta ao fundador (seção 5). A #89 fala em "menu do workspace" sem dizer se troca |
| Sidebar: rodapé | Botão do perfil com menu ("Component library", "About this prototype") ([protótipo](https://github.com/try-agora-ai/agora/raw/5329abb49391cb6ef60c164fc4fe2c6c15c7d559/.pr-assets/171/prototype/profile-menu.png)) | Nome e "Sign out" à vista | Falta o menu; os itens do protótipo são de protótipo | não | Menu do perfil com "Sign out" dentro: #89 (`Navigation / Workspace menu`) |
| Sidebar: lista de Rooms | Room ativa; ponto "Agent working" | Room ativa, vazio, carregando, erro | Falta o marcador de agent trabalhando e o "@" de menção | "@": adiado, #17 item 9. Ponto de agent: não; o desenho da #103 só cobre a Room aberta | "@" na #17. Ponto de agent: proposta A, como ponto a desenhar |
| Link "Skip to conversation" | Existe | Não existe | Falta | não | Proposta C |
| Header da Room | Nome; Members, Room context, Metis | Nome, rostos online (até 3), renomear (admin), Members | O app tem presença e renomear; falta Context e Metis | Context e Metis: adiados (épicos 2 e 5) | #90 para o componente; nada a trazer agora |
| Balão de mensagem | Autor, badge "Agent", versão "v1", anexos, evidência, "Retry response", destaque de busca | Autor nos outros, "Sending…", "Not sent · Try again" | Falta a variante de agent. Horário e agrupamento não são diferença: o protótipo também não os tem. A versão "v1" à vista contraria o glossário: a agent version "não aparece" | Versão oculta: sim, glossário "agent version". Variante de agent: adiada para #19, com design aprovado na #111 (`Actor=Agent`) | Variante de agent na proposta A (migração para o pen.dev), sem a versão; o código fica na #19 |
| Separador de dia | "Today" | Não existe | Falta | não | Completar a #92 ou criar um componente `Conversation / Day separator` no mesmo pull request |
| Linha de sistema | Não existe | Adicionado, removido, saiu, promovido, rebaixado, renomeado | App à frente | sim: #138 | Manter |
| "Digitando" | Não existe | "Ana is typing…" | App à frente | sim: #15, glossário "digitando" | Manter |
| Compositor | Anexar, mencionar, ditar, "Write with AI", placeholder variável, aviso de erro com ação, spinner "Waiting for response" | Texto, enviar, contador a partir de 19.000, erros | Falta o botão de menção. Anexar, ditar e "Write with AI" não têm épico | Menção: adiado, #17. O resto: não decidido | Menção na #17 e na #93. Anexar, ditar e "Write with AI": pergunta ao fundador (seção 5) |
| Aviso do compositor | `ComposerNotice` com título, ação opcional, some em 6 s | Uma linha acima do compositor: "Write a message before sending it.", o aviso de mensagem longa com borda vermelha e o contador a partir de 19.000 caracteres; o texto digitado fica (`room-composer.tsx`) | O app não tem título, ação nem sumiço automático | sim: formato em linha aprovado na #111 (`Conversation / Composer`, `State=Error empty`, `Error too long` e `Near limit`) | Manter. Tirar o `Feedback / Composer notice` da #93 na reescrita da proposta D |
| Grupo de pessoas | `RoomPeople` com "+n" (1, 4, 9 e 105 na galeria) | `OnlinePeople` no header, até 3 rostos | O app só mostra quem está online | não | #95 |
| Avatar de agent | Iniciais em fundo azul claro; Metis com imagem | Não existe (o catálogo usa iniciais) | Falta a variante de agent | não | #88 |
| Faixa de conexão | Não existe | Connecting, Reconnecting, Still reconnecting, Offline | App à frente; falta em Manage → Members, que o desenho previa | sim: #121, `design/121-reconnect/areas.pen` | Proposta C |
| Skeleton de carregamento | Só na galeria | Na entrada, na lista de Rooms, na Room, no catálogo, em Members | App à frente | sim | Manter |
| Diálogo de confirmação | `ConfirmationDialog` (Radix direto), lista as Rooms afetadas ao arquivar | `ConfirmDialog` sobre o shadcn | O app não lista as Rooms afetadas ao arquivar um agent | não | Proposta B |
| Empty states da Library | `SetupEmpty`, `LibraryEmpty` com ação ("Clear search", "Back to Work") | "No agents yet", "No archived agents", "No matching agents" sem ação | Falta a ação no vazio de busca | não | Proposta B |
| Primitivos shadcn | avatar, badge, button, dialog, dropdown-menu, input, popover, scroll-area, separator, sheet, sidebar, skeleton, tabs, textarea, tooltip | Os mesmos mais empty, field, label, spinner; popover e scroll-area instalados e sem uso | O app ainda não usa popover (vai usar na lista de menção) | sim: `apps/web/AGENTS.md` | Nada; a #94 usa o popover |

## 3. O que já tem issue

As issues de componente #88 a #95 cobrem boa parte da seção 2, mas o "O que construir" delas manda ler o Figma pelo MCP e usar `figma-design-to-code`. Desde o ADR-0028, o design de tela nova é no pen.dev, e o Figma só documenta o que está em produção. Alguns componentes já existem em código pelo caminho novo:

| Issue | Componente | Já existe em código? |
| --- | --- | --- |
| #88 | avatar | `person-avatar.tsx`, sem a variante de agent |
| #89 | sidebar | `work-sidebar.tsx` |
| #90 | header da Room | `work-header.tsx` |
| #91 | lista de Rooms | dentro de `work-sidebar.tsx` |
| #92 | balão de mensagem | `room-message.tsx` |
| #93 | compositor | `room-composer.tsx` |
| #94 | lista de menção | não |
| #95 | grupo de pessoas | `online-people.tsx`, só a parte de presença |

Recomendação:

- Antes de pegar qualquer uma delas, reescrever o "O que construir" para o fluxo de `docs/DESIGN.md`: desenho no pen.dev, revisão no pull request, código.
- O critério deixa de ser "fiel ao Figma" e passa a ser "fiel ao `.pen` aprovado". Isso é a correção de issue que o `AGENTS.md` pede antes do código. Fica como proposta D.

## 4. Proposta de issues

A ordem é pelo valor para a demonstração do épico 1 (#23). O roteiro dela tem sete passos:

1. duas pessoas entram;
2. uma cria a Room e adiciona a outra e um agent;
3. as duas conversam vendo quem digita;
4. "@Atlas" com a indicação de que o agent está escrevendo e a resposta;
5. o worker reinicia e a resposta chega uma vez;
6. alguém reabre e recebe o que perdeu;
7. o Owner abre a Room sem ser membro e o acesso fica no log.

Hoje os passos 1, 3 e 6 já têm interface; os passos 2, 4, 5 e 7 dependem de #17, #18–#20 e #21. As propostas abaixo cobrem o que essas issues não desenham. Tamanhos: P até um dia de agente, M até três.

| # | Título proposto | Épico | Tamanho | Bloqueada por | Por que agora |
| --- | --- | --- | --- | --- | --- |
| A | Passar para o pen.dev o agent trabalhando e a mensagem de agent aprovados no Figma, e desenhar o que falta | #1 | M | nada (o código fica com #17–#20) | O passo 4 da #23 mostra "o agent está escrevendo" e a resposta; o critério de aceite pede a mensagem de que o agent não conseguiu responder. O desenho existe e foi aprovado (#103, #111), mas só no Figma: pelo ADR-0028 o código segue o `.pen`, e a `agora.lib.pen` só tem `Working dots`. A maior parte é migração; o resto está abaixo da tabela |
| D | Reescrever as issues #88 a #95 para o fluxo do pen.dev | #83 | P | nada | Sem isso, quem pegar uma delas segue o Figma, contra o ADR-0028. Inclui juntar a #94 à #17, que já descreve a lista de menção com os mesmos textos, acrescentar à #92 o separador de dia e tirar da #93 o `Feedback / Composer notice`, que a #111 trocou pela linha acima do compositor |
| B | Desenhar no pen.dev Library → Agents: catálogo, perfil e formulário | #1 (#16 já entregou o código) | M | nada | O passo 2 da #23 parte de um agent no catálogo, e esta é a única tela do app sem design aprovado (decisão do fundador de 2026-10-15). Decide página ou Sheet para o perfil, ações na linha ou no perfil, a ação no vazio de busca e a lista de Rooms afetadas ao arquivar. Fica no escopo do épico 1: sem Knowledge, Capabilities, teste nem "With Metis" |
| C | Acabamentos de acessibilidade e da faixa de conexão | #83 | P | nada | Link "Skip to conversation" para o leitor de tela pular a sidebar, e a faixa de conexão em Manage → Members, como `design/121-reconnect/areas.pen` desenhou. Pequeno, e a demonstração passa por Manage no passo 7 |
| E | Menu do perfil na sidebar | #83 | P | D (entra na #89 reescrita, se o fundador preferir) | Tira o "Sign out" solto e dá lugar a itens futuros. Só depois da resposta sobre a troca de workspace (seção 5), para não desenhar duas vezes |

### A em detalhe: o que já está decidido e o que falta

**Já aprovado, só migrar.** O fundador aprovou a terceira rodada da #103 em 2026-10-15 ([decisões](https://github.com/try-agora-ai/agora/issues/103#issuecomment-6200433479), [promoção](https://github.com/try-agora-ai/agora/issues/103#issuecomment-6201489059)), e a #19 e a #20 já apontam para ela. A migração reproduz no pen.dev, sem redesenhar:

- **Uma linha só.** `Conversation / Working line` (`State` = One, Several, With queue, Stopped, Failed; `Placement` = Inline, Pinned) é o único sinal do trabalho do agent na conversa. Um run mostra o passo atual (`Atlas is reading Launch brief · 0:18 · View`); vários, o resumo (`Atlas and Nova are working · 2 tasks · View`); com fila, `Atlas is working · 2 waiting · View`.
- **Posição.** A linha fica sempre depois da última mensagem e desce a cada mensagem nova; se a pessoa rolou para cima, gruda acima do compositor, e clicar nela volta ao fim. O pedido não ganha marca: a ligação fica só na `Conversation / Reply quote` no topo da resposta, que entra inteira no fim. A linha some quando a resposta entra. Nada disso vai para o log da Room.
- **Painel Activity.** Aba nova do `Work / Side panel header` (`Active=Activity`), com a `Work / Activity queue`: a fila da Room agrupada por estado, com Needs attention no topo, Working, Queued e Done today; grupo vazio não aparece. No épico 1, Queued fica vazio. Cada `Work / Activity queue item` mostra o agent, o pedido citado com quem pediu, o tempo, os passos e as ações.
- **Parou ou falhou.** O aviso aparece na linha (`View` / `Dismiss`), para todos da Room, e no painel, em Needs attention (`Try again` / `Dismiss`). Nada é postado na conversa: é esse aviso que atende ao critério da #23 de mostrar que o agent não conseguiu responder.
- **Ações.** Stop, Cancel, Try again e Dismiss ficam para quem pediu e para os admins da Room. No épico 4, a fila só se cancela, sem reordenar.
- **Mensagem de agent.** `Conversation / Message bubble`, `Actor=Agent`, aprovado na #111, sem a agent version à vista.
- **Peças menores.** `Conversation / Run step`, `Conversation / Step pulse` e os ícones `reply`, `circle-alert` e `octagon-pause`. `Working dots` já está na `agora.lib.pen`.

**Ainda indefinido, a desenhar e aprovar.** Nada disso está nas telas da #103 nem da #111:

- o ponto de agent trabalhando na Room da lista da sidebar, que o protótipo tem;
- o resumo "n people · n agents" e a seção Agents do painel Members (a seção é da #17, que não tem `.pen`);
- o badge "Agent" ao lado do nome, que a #16 pede "onde quer que um agent apareça": conferir se o `Actor=Agent` aprovado já o traz antes de desenhar de novo.

A issue publicada separa as duas partes em tarefas: a migração vai à revisão do pull request como cópia fiel do Figma; o indefinido pede o "sim" do fundador como qualquer tela nova.

Fica fora da proposta, por ser de outros épicos:

- Metis e chats pessoais (#5);
- Room context, sources e skills nas respostas (#2, #3);
- Skills, Collections, Connections e Tools (#2, #4);
- anexos, ditado, "Write with AI", busca em Work e Triggers: esperam as perguntas da seção 5.

## 5. Perguntas para o fundador

São decisões de produto: este documento não as toma.

1. **Troca de workspace.** Uma pessoa pode estar em mais de um workspace e trocar pela sidebar, como no protótipo ("Switch workspace", "Add workspace")? Hoje o app mostra um workspace só.
2. **Busca em Work.** Entra em algum épico? O protótipo busca em Rooms, chats e mensagens.
3. **Triggers.** O protótipo tem a área inteira (agendamento, "New source ready", histórico), mas não há épico nem termo no glossário. É do produto?
4. **Compositor.** Anexar arquivos, ditar e "Write with AI" ficam para qual épico? "Write with AI" parece Metis (#5); anexo depende de onde o arquivo mora.
5. **Disponibilidade do agent.** O protótipo deixa criar agent "Only me" ou "Workspace". O glossário e a #16 só conhecem o agent do workspace. Fica assim?
6. **Galeria de componentes.** Uma página `/components` no build de desenvolvimento, como no protótipo, ajudaria a revisar componentes no staging? Ou a biblioteca do pen.dev basta (ADR-0028)?
7. **Perfil do agent.** Página própria, como no protótipo, ou Sheet, como no app? A proposta B decide no desenho, mas a escolha muda a navegação de "About {agent}" na lista de menção.

## Como foi feito

O protótipo rodou sem instalar nada e sem mexer no repositório dele:

```sh
cd projeto-cortex/agora-prototype && npm run preview -- --host 127.0.0.1 --port 5297 --strictPort
```

Ele usou o `node_modules` e o `dist/` que já estavam lá.

O app subiu com `NODE_ENV=development DEV_SIGN_IN=true bun run dev` neste worktree. As variáveis vieram do ambiente, sem tocar no `.env`.

As capturas são do `chrome-devtools-axi`, numa sessão própria, a 1440 × 900. O inventário das telas veio da leitura de `src/components/agora/workbench.tsx` do protótipo e de `apps/web/src/App.tsx` e `lib/route.ts` do app. Cada tela das duas tabelas foi aberta no navegador, exceto `CreateWorkspace` e os estados de convite e de entrada que precisam de email ou de uma pessoa sem workspace. Os de convite e de entrada estão desenhados em `design/123-members/png/`. `CreateWorkspace` não tem desenho nem captura. As telas internas da Library do protótipo (detalhe de source, edição e revisão de Skill, configuração de Connection) e o diálogo "Choose a new name" do app foram inventariados pelo código, sem captura; os arquivos estão citados na linha de cada um.

Durante as capturas, a API reiniciou sozinha uma vez pelo `--watch` do Node. O diálogo "Add people" aberto naquele instante mostrou "The API answered in an unexpected format." para um 502 do proxy do Vite. Ao abrir de novo, funcionou. Não é defeito do produto. Mesmo assim, a mensagem para uma API fora do ar seria "Could not reach the API.", e o diálogo mostra a de formato: vale conferir quando a #93 ou a proposta C mexerem nos avisos.
